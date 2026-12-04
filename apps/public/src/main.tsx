import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { londonDateAt } from "@coverlens/core";
import { App, type AiClient, type OwnKeyControl, type OwnKeyService } from "./App";
import { openStore, type Store } from "./store";
import { savedKey, keyRemembered, rememberKey, forgetKey, capPence, setCapPence, savedService, rememberService, LOCAL_MARKER } from "./ai/ownkeySettings";
import "./style.css";

// Own key AI (Stage 4) is off unless the person switches it on. Its code, the PDF reader and the
// only connection the page may make (to api.anthropic.com) are loaded only then.
// The page may connect only to these services (its CSP lists exactly them).
const loadAi = async (store: Store, svc: OwnKeyService, key: string, cap: number) =>
  (await import("./ai/ownkey")).makeOwnKeyAi(store, { kind: svc.kind, model: svc.model, ...(svc.baseUrl ? { baseUrl: svc.baseUrl } : {}), key: svc.kind === "local" ? "" : key, capPence: cap });

function Root({ store }: { store: Store }) {
  const [ai, setAi] = useState<AiClient | undefined>(undefined), [cap, setCap] = useState(capPence()), [remembered, setRemembered] = useState(keyRemembered()), [service, setService] = useState<OwnKeyService | null>(savedService());
  useEffect(() => { const k = savedKey(), svc = savedService(); if (k && svc) loadAi(store, svc, k, cap).then(setAi).catch(() => setAi(undefined)); }, []);
  const ownKey: OwnKeyControl = {
    on: !!ai, remembered, capPence: cap, service,
    async switchOn(svc, key, remember, pence) {
      const next = await loadAi(store, svc, key, pence);
      setCapPence(pence); setCap(pence); rememberService(svc); setService(svc); rememberKey(svc.kind === "local" ? LOCAL_MARKER : key, remember); setRemembered(remember); setAi(next);
    },
    switchOff() { forgetKey(); setRemembered(false); setAi(undefined); },
    setCap(pence) { setCapPence(pence); setCap(pence); const k = savedKey(), svc = savedService(); if (k && svc) loadAi(store, svc, k, pence).then(setAi); },
  };
  return <App store={store} today={londonDateAt(Date.now())} ai={ai} ownKey={ownKey} />;
}

const root = createRoot(document.getElementById("root")!);
openStore().then(store => root.render(<Root store={store} />));

// Offline support only where the page asks for it (the release build); same origin files only.
if (document.querySelector('meta[name="coverlens-offline"]') && "serviceWorker" in navigator && location.protocol === "https:")
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
