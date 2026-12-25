import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={cn("size-8 shrink-0", className)} viewBox="0 0 380 380">
      <rect fill="#060C1B" height="380" rx="84" width="380" />
      <path d="M219.419 90.25L173.372 136.288H256.512V215.577L300 170.817V90.25H219.419Z" fill="#4D70FF" />
      <path d="M160.582 289.75L206.628 243.712H123.488L123.488 164.423L80.0001 209.183L80.0001 289.75H160.582Z" fill="#4D70FF" />
      <path d="M173.372 136.288H123.489V163.144L206.628 244.99H256.512V215.577L173.372 136.288Z" fill="white" />
    </svg>
  );
}
