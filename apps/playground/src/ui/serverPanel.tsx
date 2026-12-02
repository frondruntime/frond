// The chat server's control panel: how slow it answers and how often it fails. It talks to the
// server's `/control` route directly; it is a tool for trying the app, not part of the app, and no
// node reads it.
import { useEffect, useState } from "react";

interface Knobs {
  readonly latencyMs: number;
  readonly failureRate: number;
}

const send = (knobs: Partial<Knobs>) =>
  fetch("/control", { method: "POST", body: JSON.stringify(knobs) }).then(
    (response) => response.json() as Promise<Knobs>
  );

export function ServerPanel() {
  const [knobs, setKnobs] = useState<Knobs | undefined>(undefined);
  useEffect(() => {
    void fetch("/control")
      .then((response) => response.json() as Promise<Knobs>)
      .then(setKnobs);
  }, []);
  if (knobs === undefined) {
    return null;
  }
  const change = (next: Partial<Knobs>) => void send(next).then(setKnobs);
  return (
    <aside className="server-panel">
      <strong>Server</strong>
      <label>
        latency {knobs.latencyMs} ms
        <input
          type="range"
          min={0}
          max={3000}
          step={50}
          value={knobs.latencyMs}
          onChange={(event) => change({ latencyMs: Number(event.target.value) })}
        />
      </label>
      <label>
        failures {Math.round(knobs.failureRate * 100)}%
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={knobs.failureRate}
          onChange={(event) => change({ failureRate: Number(event.target.value) })}
        />
      </label>
    </aside>
  );
}
