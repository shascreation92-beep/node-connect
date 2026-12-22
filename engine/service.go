//go:build windows

package main

import (
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

type service struct{}

func (*service) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	quit, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return false, 1
	}
	failed := make(chan error, 1)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		if err := servePipe(quit); err != nil {
			failed <- err
		}
	}()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case <-failed:
			return false, 2 // Windows starts the service again
		case request := <-requests:
			switch request.Cmd {
			case svc.Interrogate:
				status <- request.CurrentStatus
			case svc.Stop, svc.Shutdown:
				status <- svc.Status{State: svc.StopPending}
				_ = windows.SetEvent(quit)
				<-finished
				return false, 0
			}
		}
	}
}
