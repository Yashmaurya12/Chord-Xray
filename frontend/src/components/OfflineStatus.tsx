"use client";

import { useEffect, useState } from "react";

export function OfflineStatus() {
  const [offline, setOffline] = useState(false);
  const [workerReady, setWorkerReady] = useState(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.register("/service-worker.js")
        .then(() => navigator.serviceWorker.ready)
        .then(() => setWorkerReady(true))
        .catch(() => setWorkerReady(false));
    }
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!offline) return null;
  return <div className="offline-status" role="status" aria-live="polite">
    {workerReady
      ? "Offline · app files and tracks opened earlier may be available."
      : "Offline · reconnect to load tracks that are not saved on this device."}
  </div>;
}
