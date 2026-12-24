import type { VariantProps } from "class-variance-authority";
import { Phone } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A link that looks like a button and starts a phone call. */
export function PhoneLink({ phone, className, variant, size, children, ...props }: Omit<React.ComponentProps<"a">, "href"> & VariantProps<typeof buttonVariants> & { phone: string }) {
  return <a className={cn(buttonVariants({ variant, size }), className)} href={`tel:${phone.replace(/[^+\d]/g, "")}`} {...props}><Phone aria-hidden="true" />{children}</a>;
}
