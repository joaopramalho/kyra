import { LiveIntegrationsSurface } from "@/components/live-integrations-surface";
import { SettingsShell } from "@/components/settings-shell";
import { isPilotMode } from "@lobbystack/shared";

export default function IntegrationsPage() {
  const pilotMode = isPilotMode(process.env);
  return pilotMode
    ? <SettingsShell pilotMode><LiveIntegrationsSurface showTitle={false} showWebhooks={false} /></SettingsShell>
    : <LiveIntegrationsSurface />;
}
