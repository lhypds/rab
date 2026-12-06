// Usage tracking: reports what happens in the app to gift (POST /track).
const TRACK_URL = "https://gift.gcc3.com/track";
const APP = "rab";

export function track(action, info) {
  try {
    const body = JSON.stringify({
      app: APP,
      action,
      info: { host: location.host, path: location.pathname, ...info },
    });
    if (navigator.sendBeacon && navigator.sendBeacon(TRACK_URL, body)) return;
    fetch(TRACK_URL, { method: "POST", body, keepalive: true }).catch(() => {});
  } catch {
    // Tracking never gets in the app's way.
  }
}
