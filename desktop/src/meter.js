// Turns raw traffic counts into the live numbers on screen.
const PING_EVERY = 5000;

function createMeter({ controller, forwarder, speedUrl, now = Date.now }) {
  let session = 0;
  let start = null;
  let last = null;
  let ping = null;
  let pingAt = 0;
  let pinging = false;
  let testing = false;

  async function measurePing() {
    pinging = true;
    ping = await forwarder.ping();
    pingAt = now();
    pinging = false;
  }

  return {
    read() {
      const totals = forwarder.totals();
      const time = now();
      if (session !== controller.view.connectedAt) {
        session = controller.view.connectedAt;
        start = totals;
        last = null;
        ping = null;
        pingAt = 0;
      }
      const seconds = last ? Math.max(0.2, (time - last.time) / 1000) : 1;
      const speed = (key) => (last ? ((totals[key] - last[key]) * 8) / seconds / 1e6 : 0);
      const stats = {
        down: speed('down'), up: speed('up'), ping,
        used: totals.down + totals.up - start.down - start.up,
        seconds: Math.floor((time - session) / 1000),
      };
      last = { ...totals, time };
      if (!pinging && time - pingAt >= PING_EVERY) measurePing();
      return stats;
    },
    async test() {
      if (testing) throw new Error('A speed test is already running.');
      if (controller.view.phase !== 'connected') throw new Error('Connect first, then test the speed.');
      testing = true;
      try {
        return await forwarder.testSpeed(speedUrl);
      } finally {
        testing = false;
      }
    },
  };
}

module.exports = { createMeter };
