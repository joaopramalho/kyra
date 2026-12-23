import { ManagedClientForm } from "@/components/managed-client-form";
export default function NewManagedClientPage() { return <div className="space-y-7"><div><h1 className="type-page-title">New client</h1><p className="mt-2 max-w-2xl text-sm text-muted-foreground">Fill in the business, save the draft, then invite the owner to connect their calendar.</p></div><ManagedClientForm /></div>; }
