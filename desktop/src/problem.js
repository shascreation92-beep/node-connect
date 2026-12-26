// What a problem report says. People see these exact lines before they send them.
const PHASES = {
  starting: 'Checking access', off: 'Access is off', no_ip: 'Waiting for a work address', ready: 'Not connected', connecting: 'Connecting', connected: 'Connected',
};
const PROBLEMS = {
  auth: 'Work address sign-in rejected', refused: 'Work address is refusing connections', unreachable: 'Work address is not answering',
  laptop: 'The laptop did not use the work address', server: 'The server could not be reached',
};
const LAPTOP = { missing: 'Windows permission is needed again', declined: 'Windows permission was refused', start: 'The Windows service could not start', check: 'The laptop did not use the work address' };
const KINDS = { wifi: 'Wi-Fi', cable: 'Cable', mobile: 'Mobile data' };
const MAX_SITES = 5;

// The Wi-Fi name and the laptop's own address are left out on purpose.
function describe({ view, network, failures = [], ping = null, version }) {
  return [
    ['Status', view.phase === 'problem' ? PROBLEMS[view.problem] || 'Connection problem' : PHASES[view.phase] || view.phase],
    view.laptopProblem && ['Windows', LAPTOP[view.laptopProblem] || view.laptopProblem],
    view.offline && view.problem !== 'server' && ['Server', 'Not answering'],
    view.label && ['Work address', view.label],
    view.phase === 'connected' && ping !== null && ['Response time', `${ping} ms`],
    network && ['Network', network.online ? [KINDS[network.kind] || 'Online', view.provider].filter(Boolean).join(', ') : 'No internet'],
    ['App version', version],
    ...failures.slice(0, MAX_SITES).map(({ site, reason }) => [`Did not open: ${site}`.slice(0, 60), String(reason).slice(0, 300)]),
  ].filter(Boolean);
}

module.exports = { describe };
