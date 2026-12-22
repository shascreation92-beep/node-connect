//go:build windows

package main

import (
	"net/netip"

	"github.com/tailscale/wf"
	"golang.org/x/sys/windows"
)

// Lets traffic leave only through the tunnel. The tunnel can restart without a gap, because these
// rules stay. Windows drops them by itself if the service stops.
type firewall struct {
	session *wf.Session
}

func closeOtherRoutes(singBox string) (*firewall, error) {
	session, err := wf.New(&wf.Options{Name: "Node Connect", Description: "Whole laptop", Dynamic: true})
	if err != nil {
		return nil, err
	}
	if err := addRules(session, singBox); err != nil {
		session.Close()
		return nil, err
	}
	return &firewall{session}, nil
}

func (f *firewall) open() { _ = f.session.Close() }

func addRules(session *wf.Session, singBox string) error {
	appID, err := wf.AppID(singBox)
	if err != nil {
		return err
	}
	sublayer, err := windows.GenerateGUID()
	if err != nil {
		return err
	}
	if err := session.AddSublayer(&wf.Sublayer{ID: wf.SublayerID(sublayer), Name: "Node Connect", Weight: 0xffff}); err != nil {
		return err
	}
	const udp = uint8(windows.IPPROTO_UDP)
	is := func(field wf.FieldID, value any) *wf.Match {
		return &wf.Match{Field: field, Op: wf.MatchTypeEqual, Value: value}
	}
	inside := func(ranges ...string) (matches []*wf.Match) {
		for _, r := range ranges {
			matches = append(matches, is(wf.FieldIPRemoteAddress, netip.MustParsePrefix(r)))
		}
		return matches
	}
	loopback := &wf.Match{Field: wf.FieldFlags, Op: wf.MatchTypeFlagsAllSet, Value: wf.ConditionFlagIsLoopback}
	v4, v6 := wf.LayerALEAuthConnectV4, wf.LayerALEAuthConnectV6

	// The highest weight that matches decides.
	rules := []wf.Rule{
		{Name: "Tunnel program", Layer: v4, Weight: 50, Action: wf.ActionPermit, Conditions: []*wf.Match{is(wf.FieldALEAppID, appID)}},
		{Name: "Tunnel program", Layer: v6, Weight: 50, Action: wf.ActionPermit, Conditions: []*wf.Match{is(wf.FieldALEAppID, appID)}},
		{Name: "This laptop", Layer: v4, Weight: 40, Action: wf.ActionPermit, Conditions: []*wf.Match{loopback}},
		{Name: "This laptop", Layer: v6, Weight: 40, Action: wf.ActionPermit, Conditions: []*wf.Match{loopback}},
		{Name: "Through the tunnel", Layer: v4, Weight: 40, Action: wf.ActionPermit, Conditions: []*wf.Match{is(wf.FieldIPLocalAddress, netip.MustParseAddr(tunnelAddress4))}},
		{Name: "Through the tunnel", Layer: v6, Weight: 40, Action: wf.ActionPermit, Conditions: []*wf.Match{is(wf.FieldIPLocalAddress, netip.MustParseAddr(tunnelAddress6))}},
		{Name: "Website lookups outside the tunnel", Layer: v4, Weight: 30, Action: wf.ActionBlock, Conditions: []*wf.Match{is(wf.FieldIPRemotePort, uint16(53))}},
		{Name: "Website lookups outside the tunnel", Layer: v6, Weight: 30, Action: wf.ActionBlock, Conditions: []*wf.Match{is(wf.FieldIPRemotePort, uint16(53))}},
		{Name: "Joining a network", Layer: v4, Weight: 20, Action: wf.ActionPermit, Conditions: []*wf.Match{is(wf.FieldIPProtocol, udp), is(wf.FieldIPLocalPort, uint16(68)), is(wf.FieldIPRemotePort, uint16(67))}},
		{Name: "Joining a network", Layer: v6, Weight: 20, Action: wf.ActionPermit, Conditions: []*wf.Match{is(wf.FieldIPProtocol, udp), is(wf.FieldIPLocalPort, uint16(546)), is(wf.FieldIPRemotePort, uint16(547))}},
		{Name: "Local network", Layer: v4, Weight: 10, Action: wf.ActionPermit, Conditions: inside("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "224.0.0.0/4", "255.255.255.255/32")},
		{Name: "Local network", Layer: v6, Weight: 10, Action: wf.ActionPermit, Conditions: inside("fe80::/10", "fc00::/7", "ff00::/8")},
		{Name: "Everything else", Layer: v4, Weight: 0, Action: wf.ActionBlock},
		{Name: "Everything else", Layer: v6, Weight: 0, Action: wf.ActionBlock},
	}
	// All at once, so there is never a half-built set.
	transaction, err := session.BeginTransaction()
	if err != nil {
		return err
	}
	for i := range rules {
		id, err := windows.GenerateGUID()
		if err == nil {
			rules[i].ID, rules[i].Sublayer = wf.RuleID(id), wf.SublayerID(sublayer)
			err = session.AddRule(&rules[i])
		}
		if err != nil {
			_ = transaction.Abort()
			return err
		}
	}
	return transaction.Commit()
}
