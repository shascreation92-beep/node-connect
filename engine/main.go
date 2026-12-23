//go:build windows

// The Windows service behind "Whole laptop". It runs with admin rights so the app does not have to.
//
//	install     copies itself to Program Files and starts the service (needs admin rights)
//	uninstall   removes all of that
//	check URL   prints what a website sees from this laptop
//	network     prints which network this laptop is on, once a second
//
// Windows itself starts it without a command, as the service.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/sys/windows/svc"
)

// Raise this when an update to the service has to reach laptops. People then approve it once more.
// Keep it equal to ENGINE in desktop/src/laptop.js.
const engineVersion = 2

const serviceName = "NodeConnectEngine"

// The SHA-256 of the sing-box.exe that belongs to this build. The release workflow fills it in.
var singBoxHash = ""

func main() {
	if inService, err := svc.IsWindowsService(); err == nil && inService {
		if err := svc.Run(serviceName, &service{}); err != nil {
			os.Exit(1)
		}
		return
	}
	command := ""
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	var err error
	switch {
	case command == "install":
		err = install()
	case command == "uninstall":
		err = uninstall()
	case command == "check" && len(os.Args) == 3:
		err = check(os.Args[2])
	case command == "network":
		err = watchNetwork()
	default:
		err = errors.New("use install, uninstall, check URL or network")
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// Runs as an ordinary program, so it takes the same route as every other app on the laptop.
func check(url string) error {
	client := &http.Client{Timeout: 12 * time.Second, Transport: &http.Transport{TLSHandshakeTimeout: 10 * time.Second}}
	var failure error
	for try := 0; try < 3; try++ {
		if try > 0 {
			time.Sleep(time.Second)
		}
		var seen struct {
			IP      string `json:"ip"`
			Country string `json:"country"`
		}
		reply, err := client.Get(url)
		if err == nil {
			err = json.NewDecoder(io.LimitReader(reply.Body, 4096)).Decode(&seen)
			reply.Body.Close()
		}
		if err == nil && seen.IP != "" {
			return json.NewEncoder(os.Stdout).Encode(seen)
		}
		failure = errors.Join(errors.New("no answer"), err)
	}
	return failure
}

func installFolder() (string, error) {
	folder := os.Getenv("ProgramW6432")
	if folder == "" {
		folder = os.Getenv("ProgramFiles")
	}
	if folder == "" {
		return "", errors.New("the Program Files folder was not found")
	}
	return filepath.Join(folder, "Node Connect Engine"), nil
}
