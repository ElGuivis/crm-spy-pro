import { useId } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import type { RFMGroupKey } from '@/lib/rfm/types';
import { RFM_GROUPS, segmentInfo } from '@/lib/rfm/segments';

interface Props {
  /** Grupo escolhido: mostra só os segmentos dele. */
  group: RFMGroupKey | '';
  /** Segmentos que existem na loja (nomes antigos que não estão no catálogo também aparecem). */
  allSegments: string[];
  value: string[];
  onChange: (next: string[]) => void;
}

/** Lista de segmentos agrupada por grupo de prioridade, com a explicação curta de cada um. */
export function SegmentChecklist({ group, allSegments, value, onChange }: Props) {
  const baseId = useId();
  const sections: Array<{ key: string; title: string; names: readonly string[] }> = RFM_GROUPS
    .filter((g) => !group || g.key === group)
    .map((g) => ({ key: g.key, title: g.title, names: g.segments }));
  const extras = group ? [] : allSegments.filter((s) => s && !segmentInfo(s));
  if (extras.length) sections.push({ key: 'outros', title: 'Outros nomes desta loja', names: extras });

  const toggle = (name: string, checked: boolean) => {
    onChange(checked ? [...value, name] : value.filter((v) => v !== name));
  };

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">Segmentos <span className="font-normal text-muted-foreground">(opcional)</span></legend>
      {sections.map((section) => (
        <div key={section.key} className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">{section.title}</p>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {section.names.map((name) => {
              const id = `${baseId}-${name}`;
              const who = segmentInfo(name)?.who;
              return (
                <div key={name} className="flex items-start gap-2 rounded-md p-1.5 hover:bg-muted/50">
                  <Checkbox id={id} checked={value.includes(name)} onCheckedChange={(c) => toggle(name, c === true)} className="mt-0.5" />
                  <Label htmlFor={id} className="cursor-pointer text-sm font-normal leading-snug">
                    {name}
                    {who && <span className="block text-xs text-muted-foreground">{who}</span>}
                  </Label>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </fieldset>
  );
}
