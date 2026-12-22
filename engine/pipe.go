//go:build windows

package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

const pipeName = `\\.\pipe\node-connect-engine`

// Windows itself, admins, and people signed in at this laptop. Nobody over the network.
const pipeAccess = "D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)"

type command struct {
	Start *plan `json:"start"`
}

type update struct {
	Engine int    `json:"engine,omitempty"`
	State  string `json:"state"` // idle, starting, on, retrying, failed
	Reason string `json:"reason,omitempty"`
}

// One app at a time. The laptop goes back to its normal internet as soon as the app lets go of
// the pipe, also when the app crashes, so nobody is left offline.
func servePipe(quit windows.Handle) error {
	for {
		handle, err := acceptApp(quit)
		if err != nil || handle == 0 {
			return err
		}
		program, err := clientProgram(handle)
		pipe := os.NewFile(uintptr(handle), pipeName)
		if err == nil {
			runSession(pipe, program, quit)
		}
		pipe.Close()
	}
}

// Returns 0 without an error when the service has to stop.
func acceptApp(quit windows.Handle) (windows.Handle, error) {
	access, err := windows.SecurityDescriptorFromString(pipeAccess)
	if err != nil {
		return 0, err
	}
	name, err := windows.UTF16PtrFromString(pipeName)
	if err != nil {
		return 0, err
	}
	attributes := windows.SecurityAttributes{SecurityDescriptor: access}
	attributes.Length = uint32(unsafe.Sizeof(attributes))
	handle, err := windows.CreateNamedPipe(name,
		windows.PIPE_ACCESS_DUPLEX|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_FIRST_PIPE_INSTANCE,
		windows.PIPE_TYPE_BYTE|windows.PIPE_REJECT_REMOTE_CLIENTS, 1, 4096, 4096, 0, &attributes)
	if err != nil {
		return 0, fmt.Errorf("create pipe: %w", err)
	}
	connected, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		windows.CloseHandle(handle)
		return 0, err
	}
	defer windows.CloseHandle(connected)
	waiting := windows.Overlapped{HEvent: connected}
	err = windows.ConnectNamedPipe(handle, &waiting)
	if errors.Is(err, windows.ERROR_IO_PENDING) {
		var which uint32
		which, err = windows.WaitForMultipleObjects([]windows.Handle{connected, quit}, false, windows.INFINITE)
		if err == nil && which != windows.WAIT_OBJECT_0 {
			var ignored uint32
			_ = windows.CancelIoEx(handle, &waiting)
			_ = windows.GetOverlappedResult(handle, &waiting, &ignored, true)
			windows.CloseHandle(handle)
			return 0, nil
		}
	}
	if err != nil && !errors.Is(err, windows.ERROR_PIPE_CONNECTED) {
		windows.CloseHandle(handle)
		return 0, fmt.Errorf("wait for the app: %w", err)
	}
	return handle, nil
}

// The app must reach its proxy and server without going through itself. Its file path comes from
// Windows, not from the app, so another program cannot claim to be it.
func clientProgram(pipe windows.Handle) (string, error) {
	var id uint32
	if err := windows.GetNamedPipeClientProcessId(pipe, &id); err != nil {
		return "", err
	}
	process, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, id)
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(process)
	path := make([]uint16, windows.MAX_LONG_PATH)
	size := uint32(len(path))
	if err := windows.QueryFullProcessImageName(process, 0, &path[0], &size); err != nil {
		return "", err
	}
	return windows.UTF16ToString(path[:size]), nil
}

func runSession(pipe *os.File, program string, quit windows.Handle) {
	updates := json.NewEncoder(pipe)
	tell := func(u update) { _ = updates.Encode(u) }
	commands := make(chan plan)
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		lines := bufio.NewScanner(pipe)
		for lines.Scan() {
			var next command
			if json.Unmarshal(lines.Bytes(), &next) != nil || next.Start == nil {
				return
			}
			commands <- *next.Start
		}
	}()
	stopping := make(chan struct{})
	sessionOver := make(chan struct{})
	go func() {
		defer close(stopping)
		for {
			if which, err := windows.WaitForSingleObject(quit, 500); err != nil || which == windows.WAIT_OBJECT_0 {
				return
			}
			select {
			case <-sessionOver:
				return
			default:
			}
		}
	}()
	defer close(sessionOver)

	tell(update{Engine: engineVersion, State: "idle"})
	tunnel := newTunnel(program, tell)
	defer tunnel.close()
	for {
		select {
		case next := <-commands:
			tunnel.start(next)
		case <-tunnel.stopped:
			tunnel.lost()
		case <-tunnel.nextTry:
			tunnel.relaunch()
		case <-ended:
			return
		case <-stopping:
			pipe.Close()
			for {
				select {
				case <-commands:
				case <-ended:
					return
				}
			}
		}
	}
}
