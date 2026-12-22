//go:build windows

package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

func install() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	engine, err := os.ReadFile(self)
	if err != nil {
		return err
	}
	singBox, err := os.ReadFile(filepath.Join(filepath.Dir(self), "sing-box.exe"))
	if err != nil {
		return err
	}
	// The app folder can be changed without admin rights, so the file is checked before it gets them.
	sum := sha256.Sum256(singBox)
	if !strings.EqualFold(hex.EncodeToString(sum[:]), singBoxHash) {
		return errors.New("sing-box.exe is not the file this version was built with")
	}
	folder, err := installFolder()
	if err != nil {
		return err
	}
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()

	program := filepath.Join(folder, "node-connect-engine.exe")
	existing, err := manager.OpenService(serviceName)
	if err == nil {
		defer existing.Close()
		if err := stop(existing); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return err
	}
	if err := replaceFile(program, engine); err != nil {
		return err
	}
	if err := replaceFile(filepath.Join(folder, "sing-box.exe"), singBox); err != nil {
		return err
	}

	entry := existing
	if entry == nil {
		entry, err = manager.CreateService(serviceName, program, mgr.Config{
			StartType:   mgr.StartAutomatic,
			DisplayName: "Node Connect whole laptop",
			Description: "Sends this laptop's internet through its work IP while Node Connect is connected.",
		})
		if err != nil {
			return fmt.Errorf("create service: %w", err)
		}
		defer entry.Close()
	}
	restart := mgr.RecoveryAction{Type: mgr.ServiceRestart, Delay: 2 * time.Second}
	if err := entry.SetRecoveryActions([]mgr.RecoveryAction{restart, restart, restart}, 86400); err != nil {
		return err
	}
	if err := entry.Start(); err != nil {
		return fmt.Errorf("start service: %w", err)
	}
	return waitFor(entry, svc.Running)
}

func uninstall() error {
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer manager.Disconnect()
	if entry, err := manager.OpenService(serviceName); err == nil {
		defer entry.Close()
		if err := stop(entry); err != nil {
			return err
		}
		if err := entry.Delete(); err != nil {
			return err
		}
	}
	folder, err := installFolder()
	if err != nil {
		return err
	}
	if err := os.RemoveAll(folder); err != nil {
		// This program cannot delete its own file while it runs, so Windows does it at the next restart.
		for _, path := range []string{filepath.Join(folder, "node-connect-engine.exe"), folder} {
			if name, err := windows.UTF16PtrFromString(path); err == nil {
				_ = windows.MoveFileEx(name, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
			}
		}
	}
	return nil
}

func stop(entry *mgr.Service) error {
	if _, err := entry.Control(svc.Stop); err != nil && !errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) {
		return fmt.Errorf("stop service: %w", err)
	}
	return waitFor(entry, svc.Stopped)
}

func waitFor(entry *mgr.Service, wanted svc.State) error {
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		status, err := entry.Query()
		if err != nil {
			return err
		}
		if status.State == wanted {
			return nil
		}
	}
	return errors.New("the service took too long to respond")
}

// A program that has just stopped can keep its file locked for a moment.
func replaceFile(path string, data []byte) (err error) {
	for try := 0; try < 20; try++ {
		if err = os.WriteFile(path, data, 0o755); err == nil {
			return nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	return err
}
