//go:build windows

package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	includeGateways = 0x80 // GAA_FLAG_INCLUDE_GATEWAYS
	mobileGSM       = 243
	mobileCDMA      = 244
)

// What the laptop is connected to, and how many bytes went through it so far.
type network struct {
	ID    string `json:"id"` // changes with every network, also from one Wi-Fi to another
	Index uint32 `json:"index"`
	Kind  string `json:"kind"` // wifi, cable, mobile, other
	Down  uint64 `json:"down"`
	Up    uint64 `json:"up"`
}

// Prints one line a second until the app closes the input. Needs no admin rights.
func watchNetwork() error {
	closed := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		close(closed)
	}()
	lines := json.NewEncoder(os.Stdout)
	every := time.NewTicker(time.Second)
	defer every.Stop()
	for {
		now, err := currentNetwork()
		if err != nil {
			return err
		}
		if err := lines.Encode(now); err != nil {
			return nil // the app is gone
		}
		select {
		case <-closed:
			return nil
		case <-every.C:
		}
	}
}

// The real network, also while the tunnel is up. Offline gives an empty ID.
func currentNetwork() (network, error) {
	size := uint32(16 * 1024)
	var buffer []byte
	for {
		buffer = make([]byte, size)
		err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, includeGateways, 0, (*windows.IpAdapterAddresses)(unsafe.Pointer(&buffer[0])), &size)
		if err == nil {
			break
		}
		if errors.Is(err, windows.ERROR_NO_DATA) {
			return network{}, nil
		}
		if !errors.Is(err, windows.ERROR_BUFFER_OVERFLOW) {
			return network{}, err
		}
	}
	var best *windows.IpAdapterAddresses
	for a := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buffer[0])); a != nil; a = a.Next {
		if a.OperStatus != windows.IfOperStatusUp || a.FirstGatewayAddress == nil ||
			a.IfType == windows.IF_TYPE_SOFTWARE_LOOPBACK || a.IfType == windows.IF_TYPE_TUNNEL ||
			windows.UTF16PtrToString(a.FriendlyName) == tunnelName {
			continue
		}
		if best == nil || a.Ipv4Metric < best.Ipv4Metric {
			best = a
		}
	}
	if best == nil {
		return network{}, nil
	}
	row := windows.MibIfRow2{InterfaceLuid: best.Luid}
	if err := windows.GetIfEntry2Ex(windows.MibIfEntryNormal, &row); err != nil {
		return network{}, nil // it went away just now
	}
	kind := map[uint32]string{
		windows.IF_TYPE_IEEE80211: "wifi", windows.IF_TYPE_ETHERNET_CSMACD: "cable", mobileGSM: "mobile", mobileCDMA: "mobile",
	}[best.IfType]
	if kind == "" {
		kind = "other"
	}
	return network{ID: best.NetworkGuid.String(), Index: best.IfIndex, Kind: kind, Down: row.InOctets, Up: row.OutOctets}, nil
}
