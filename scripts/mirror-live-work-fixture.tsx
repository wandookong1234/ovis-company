import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PaneTerminal } from "../src/components/PaneTerminal.tsx";
import { SettingsProvider } from "../src/lib/settings.ts";
import "../src/styles.css";

declare global {
  interface Window {
    selectFixturePane: (pane: string) => void;
  }
}

const chat = new URLSearchParams(location.search).has("chat");

function Fixture() {
  const [pane, setPane] = useState("first");
  window.selectFixturePane = setPane;
  return <div className="terminal-host" data-fixture-pane={pane} style={{ position: "absolute", inset: 0 }}>
    <PaneTerminal paneId={pane} mirrored view={chat ? "chat" : "terminal"}
      agent={chat ? "opencode" : null} agentStatus={chat ? "working" : undefined}
      terminalFontSize={14} terminalWheelSpeed={1} terminalFontFamily="" theme="dark" palette="amber" />
  </div>;
}

createRoot(document.getElementById("root")!).render(<SettingsProvider><Fixture /></SettingsProvider>);
