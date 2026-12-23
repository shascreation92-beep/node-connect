//go:build windows

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	tunnelName     = "Node Connect"
	tunnelAddress4 = "172.19.0.1"
	tunnelAddress6 = "fdfe:dcba:9876::1"
	startTime      = 25 * time.Second
	slowestRetry   = 10 * time.Second
)

// What the app asks for: the port of its own relay, and names it must be able to look up without
// the tunnel (its server and proxy), so it can recover when the tunnel has no connection.
type plan struct {
	Port   int      `json:"port"`
	Direct []string `json:"direct"`
}

var hostName = regexp.MustCompile(`^(?i)[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)

func (p plan) valid() bool {
	if p.Port < 1024 || p.Port > 65535 || len(p.Direct) > 10 {
		return false
	}
	for _, name := range p.Direct {
		if !hostName.MatchString(name) {
			return false
		}
	}
	return true
}

type tunnel struct {
	program  string
	tell     func(update)
	stopped  chan struct{}
	nextTry  <-chan time.Time
	firewall *firewall
	plan     plan
	child    *child
	retry    time.Duration
}

func newTunnel(program string, tell func(update)) *tunnel {
	return &tunnel{program: program, tell: tell, stopped: make(chan struct{}, 1)}
}

func (t *tunnel) start(next plan) {
	if !next.valid() {
		t.fail(errors.New("the app sent an unusable request"))
		return
	}
	t.plan = next
	t.retry = time.Second
	t.stopChild()
	t.tell(update{State: "starting"})
	folder, err := installFolder()
	if err != nil {
		t.fail(err)
		return
	}
	// First close every way out, then open the tunnel. The other way round would leak.
	if t.firewall == nil {
		if t.firewall, err = closeOtherRoutes(filepath.Join(folder, "sing-box.exe")); err != nil {
			t.fail(fmt.Errorf("firewall: %w", err))
			return
		}
	}
	if err := t.launch(); err != nil {
		t.fail(err)
		return
	}
	t.tell(update{State: "on"})
}

// Everything else stays blocked until it is back, so the real address does not slip out.
func (t *tunnel) lost() {
	t.stopChild()
	t.tell(update{State: "retrying"})
	t.nextTry = time.After(t.retry)
	t.retry = min(t.retry*2, slowestRetry)
}

func (t *tunnel) relaunch() {
	if err := t.launch(); err != nil {
		t.lost()
		return
	}
	t.retry = time.Second
	t.tell(update{State: "on"})
}

func (t *tunnel) fail(err error) {
	t.close()
	t.tell(update{State: "failed", Reason: err.Error()})
}

func (t *tunnel) close() {
	t.stopChild()
	if t.firewall != nil {
		t.firewall.open()
		t.firewall = nil
	}
	forgetNames()
}

func (t *tunnel) stopChild() {
	t.nextTry = nil
	if t.child != nil {
		t.child.stop()
		t.child = nil
	}
	select {
	case <-t.stopped:
	default:
	}
}

func (t *tunnel) launch() error {
	folder, err := installFolder()
	if err != nil {
		return err
	}
	settings, err := json.Marshal(singBoxSettings(t.plan, t.program))
	if err != nil {
		return err
	}
	running, err := startChild(filepath.Join(folder, "sing-box.exe"), folder, settings)
	if err != nil {
		return err
	}
	if err := running.waitUntilReady(); err != nil {
		running.stop()
		return err
	}
	t.child = running
	forgetNames()
	go func() {
		<-running.done
		if !running.wasStopped() {
			select {
			case t.stopped <- struct{}{}:
			default:
			}
		}
	}()
	return nil
}

func singBoxSettings(p plan, program string) map[string]any {
	type object = map[string]any
	return object{
		"log": object{"level": "error", "timestamp": false},
		"dns": object{
			"servers": []object{
				// Port 443, because many proxies refuse port 53.
				{"type": "https", "tag": "through-tunnel", "server": "1.1.1.1", "detour": "work-ip"},
				{"type": "local", "tag": "normal"},
				// Programs get a stand-in address, and the proxy gets the website's name, just like
				// from the work browser. Some proxies turn down plain addresses.
				{"type": "fakeip", "tag": "by-name", "inet4_range": "198.18.0.0/15"},
			},
			"rules": []object{
				{"domain": append([]string{"localhost"}, p.Direct...), "action": "route", "server": "normal"},
				{"query_type": []string{"A", "AAAA"}, "action": "route", "server": "by-name"},
			},
			"final":    "through-tunnel",
			"strategy": "ipv4_only",
		},
		"inbounds": []object{{
			"type": "tun", "tag": "laptop", "interface_name": tunnelName,
			"address": []string{tunnelAddress4 + "/30", tunnelAddress6 + "/126"},
			"mtu":     1500, "auto_route": true, "strict_route": true, "stack": "mixed",
		}},
		"outbounds": []object{
			{"type": "http", "tag": "work-ip", "server": "127.0.0.1", "server_port": p.Port},
			{"type": "direct", "tag": "normal"},
		},
		"route": object{
			"auto_detect_interface":   true,
			"default_domain_resolver": "normal",
			"rules": []object{
				{"port": 53, "action": "hijack-dns"},
				{"process_path": program, "action": "route", "outbound": "normal"},
				{"ip_is_private": true, "action": "route", "outbound": "normal"}, // printers and shared folders
				// These proxies carry TCP only. Refusing the rest makes browsers and calls fall back
				// to TCP. Letting it out would show the real address.
				{"network": []string{"udp", "icmp"}, "action": "reject"},
				{"ip_version": 6, "action": "reject"},
			},
			"final": "work-ip",
		},
	}
}

type child struct {
	command *exec.Cmd
	job     windows.Handle
	done    chan struct{}
	output  tail
	mutex   sync.Mutex
	ended   bool
}

func startChild(program, folder string, settings []byte) (*child, error) {
	// Everything in this job ends with the service, so sing-box can never outlive it.
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		windows.CloseHandle(job)
		return nil, err
	}
	c := &child{command: exec.Command(program, "run", "-c", "stdin"), job: job, done: make(chan struct{})}
	c.command.Dir = folder
	c.command.Stdin = bytes.NewReader(settings)
	c.command.Stdout = &c.output
	c.command.Stderr = &c.output
	c.command.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := c.command.Start(); err != nil {
		windows.CloseHandle(job)
		return nil, err
	}
	process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(c.command.Process.Pid))
	if err == nil {
		err = windows.AssignProcessToJobObject(job, process)
		windows.CloseHandle(process)
	}
	if err != nil {
		_ = c.command.Process.Kill()
	}
	go func() {
		_ = c.command.Wait()
		close(c.done)
	}()
	if err != nil {
		<-c.done
		windows.CloseHandle(job)
		return nil, err
	}
	return c, nil
}

func (c *child) waitUntilReady() error {
	deadline := time.After(startTime)
	for {
		select {
		case <-c.done:
			return fmt.Errorf("sing-box stopped: %s", c.output.String())
		case <-deadline:
			return errors.New("the tunnel took too long to start")
		case <-time.After(150 * time.Millisecond):
		}
		addresses, err := net.InterfaceAddrs()
		if err != nil {
			continue
		}
		for _, address := range addresses {
			if network, ok := address.(*net.IPNet); ok && network.IP.String() == tunnelAddress4 {
				return nil
			}
		}
	}
}

func (c *child) stop() {
	c.mutex.Lock()
	already := c.ended
	c.ended = true
	c.mutex.Unlock()
	if already {
		return
	}
	_ = c.command.Process.Kill()
	<-c.done
	windows.CloseHandle(c.job)
}

func (c *child) wasStopped() bool {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.ended
}

// Keeps the last few hundred characters, enough to say why it stopped.
type tail struct {
	mutex sync.Mutex
	text  []byte
}

func (t *tail) Write(data []byte) (int, error) {
	t.mutex.Lock()
	defer t.mutex.Unlock()
	t.text = append(t.text, data...)
	if len(t.text) > 600 {
		t.text = append([]byte(nil), t.text[len(t.text)-600:]...)
	}
	return len(data), nil
}

func (t *tail) String() string {
	t.mutex.Lock()
	defer t.mutex.Unlock()
	return strings.TrimSpace(string(t.text))
}

// Clears remembered website addresses, so the old connection's answers are not used on the new one.
func forgetNames() {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return
	}
	limit, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	flush := exec.CommandContext(limit, filepath.Join(system, "ipconfig.exe"), "/flushdns")
	flush.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	flush.Env = os.Environ()
	_ = flush.Run()
}
