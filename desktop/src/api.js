class ApiError extends Error {
  constructor(message, { status = 0, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function createApi(baseUrl) {
  async function post(path, data, token) {
    let response;
    try {
      response = await fetch(baseUrl + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ApiError('Could not reach the server. Check your internet connection and try again.');
    }
    const reply = await response.json().catch(() => null);
    if (!response.ok || !reply) {
      throw new ApiError(reply?.error || 'The server did not answer properly. Try again in a minute.', { status: response.status, code: reply?.code });
    }
    return reply;
  }

  return {
    ipUrl: `${baseUrl}/api/ip`,
    speedUrl: `${baseUrl}/api/speed`,
    ownIp: () => fetch(`${baseUrl}/api/ip`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json()).then((r) => String(r.ip || '')),
    register: (data) => post('/api/device/register', data),
    checkIn: (token, data) => post('/api/device/check-in', data, token),
    forget: (token) => post('/api/device/forget', {}, token),
  };
}

module.exports = { ApiError, createApi };
