import { LiveAgentBasicSettingsSurface } from "@/components/live-agent-basic-settings-surface";
import { LmcInboundNumberCard } from "@/components/lmc-inbound-number-card";

export default function AgentBasicSettingsPage() { return <div className="flex flex-col gap-10"><LmcInboundNumberCard /><LiveAgentBasicSettingsSurface /></div>; }
