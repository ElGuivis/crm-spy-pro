import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface Props {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  hint?: string;
  placeholder?: string;
  compact?: boolean;
}

/** Campo numérico com rótulo visível (aceita "4,99"); erro e dica ligados por aria-describedby. */
export function DecimalField({ id, label, value, onChange, error, hint, placeholder = "0,00", compact = true }: Props) {
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className={cn(compact ? "text-[11px] font-normal text-muted-foreground" : "text-sm")}>{label}</Label>
      <Input
        id={id}
        name={id}
        value={value}
        inputMode="decimal"
        autoComplete="off"
        placeholder={placeholder}
        className={compact ? "h-8" : undefined}
        aria-invalid={!!error}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
      />
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p id={`${id}-error`} aria-live="polite" className="text-[11px] text-destructive">{error}</p>}
    </div>
  );
}
