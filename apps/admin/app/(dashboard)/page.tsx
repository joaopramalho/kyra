import { isPilotMode } from "@lobbystack/shared";
import { LiveOverviewSurface } from "@/components/live-overview-surface";

export default function HomePage() {
  return <LiveOverviewSurface pilotMode={isPilotMode(process.env)} />;
}
