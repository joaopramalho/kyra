import { isPilotMode } from "@lobbystack/shared";

import { LiveNotificationSettingsSurface } from "@/components/live-notification-settings-surface";

export default function NotificationsPage() { return <LiveNotificationSettingsSurface essentialsOnly={isPilotMode(process.env)} />; }
