import { Search } from "lucide-react";

import { Input } from "@/components/ui/input";

export function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative w-full sm:max-w-sm">
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 start-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label={label} className="ps-10" onChange={(event) => onChange(event.target.value)} placeholder={label} type="search" value={value} />
    </div>
  );
}
