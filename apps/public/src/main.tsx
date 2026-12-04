import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { londonDateAt } from "@coverlens/core";
import { App, type AiClient, type OwnKeyControl } from "./App";
import { openStore, type Store } from "./store";
import { savedKey, keyRemembered, rememberKey, forgetKey, capPence, setCapPence } from "./ai/ownkeySettings";
import "./style.css";

// Own key AI (Stage 4) is off unless the person switches it on. Its code, the PDF reader and the
// only connection the page may make (to api.anthropic.com) are loaded only then.
const loadAi = async (store: Store, key: string, cap: number) => (await import("./ai/ownkey")).makeOwnKeyAi(store, { key, capPence: cap });

function Root({ store }: { store: Store }) {
  const [ai, setAi] = useState<AiClient | undefined>(undefined), [cap, setCap] = useState(capPence()), [remembered, setRemembered] = useState(keyRemembered());
  useEffect(() => { const k = savedKey(); if (k) loadAi(store, k, cap).then(setAi).catch(() => setAi(undefined)); }, []);
  const ownKey: OwnKeyControl = {
    on: !!ai, remembered, capPence: cap,
    async switchOn(key, remember, pence) { setCapPence(pence); setCap(pence); rememberKey(key, remember); setRemembered(remember); setAi(await loadAi(store, key, pence)); },
    switchOff() { forgetKey(); setRemembered(false); setAi(undefined); },
    setCap(pence) { setCapPence(pence); setCap(pence); const k = savedKey(); if (k) loadAi(store, k, pence).then(setAi); },
  };
  return <App store={store} today={londonDateAt(Date.now())} ai={ai} ownKey={ownKey} />;
}

const root = createRoot(document.getElementById("root")!);
openStore().then(store => root.render(<Root store={store} />));

// Offline support only where the page asks for it (the release build); same origin files only.
if (document.querySelector('meta[name="coverlens-offline"]') && "serviceWorker" in navigator && location.protocol === "https:")
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
