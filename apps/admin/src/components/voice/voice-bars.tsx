import { cn } from "@/lib/utils";
import type { VoiceRingState } from "@/components/voice/voice-ring";

const heights = [38, 72, 100, 58, 84, 44];

/** The small version of the receptionist's blades, for rows, menus and labels. */
export function VoiceBars({ state = "idle", className }: { state?: VoiceRingState; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex h-4 shrink-0 items-center gap-[2px]", className)}>
      {heights.map((height, index) => (
        <i
          className={cn("w-[2.5px] rounded-[1px] bg-current", state === "live" && "voice-bar-live", state === "off" && "opacity-50")}
          key={index}
          style={{ height: `${state === "off" ? 22 : height}%`, animationDelay: `${index * -170}ms` }}
        />
      ))}
    </span>
  );
}
