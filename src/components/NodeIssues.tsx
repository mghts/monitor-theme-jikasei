import { createContext, useContext } from "react"
import { Check, ChevronDown, TriangleAlert } from "lucide-react"
import { DropdownMenu } from "radix-ui"

import { Button } from "@/components/ui/button"
import { issueLabel, issueLabels, type IssueFilter } from "@/lib/node-issues"

const filters = Object.keys(issueLabels) as IssueFilter[]
export const IssueReasons = createContext<ReadonlyMap<number, string[]> | null>(null)

export function NodeIssueLine({ id }: { id: number }) {
  const reasons = useContext(IssueReasons)?.get(id)
  if (!reasons) return null
  return (
    <div data-issue-reasons="" className="tnum mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-xs font-medium text-[color-mix(in_oklab,var(--chart-8)_58%,var(--foreground))]">
      {reasons.map(text => <span key={text} className="inline-flex items-center gap-1 whitespace-nowrap">
        <span aria-hidden="true" className="size-1 rounded-full bg-current" />{text}
      </span>)}
    </div>
  )
}

export type IssueMenuProps = {
  filter: IssueFilter | null
  counts: Record<IssueFilter, number>
  onPick: (filter: IssueFilter | null) => void
}

export function NodeIssueMenu({ filter, counts, onPick }: IssueMenuProps) {
  const title = filter ? issueLabel(filter) : "异常节点"
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" size="sm" variant={filter ? "secondary" : "outline"} className="tap tap-8 mt-1 max-sm:gap-1 max-sm:has-[>svg]:px-2"
          data-node-issues="" aria-label={`异常筛选，${title} ${counts[filter ?? "all"]} 台`} title={title}>
          <TriangleAlert aria-hidden="true" className={filter ? "text-[var(--chart-8)]" : "text-muted-foreground"} />
          <span className="hidden sm:inline">异常</span>
          <span className="tnum">{counts[filter ?? "all"]}</span>
          <ChevronDown aria-hidden="true" className="hidden size-3 text-muted-foreground sm:block" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} collisionPadding={12} aria-label="异常筛选"
          className="z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto rounded-md border bg-popover p-1 text-sm text-popover-foreground shadow-md">
          <DropdownMenu.RadioGroup value={filter ?? ""}>
            {filters.map(key => (
              <DropdownMenu.RadioItem key={key} value={key} data-issue-option={key} onSelect={() => onPick(key)}
                className="flex min-h-9 cursor-default items-center gap-2 rounded-sm px-2.5 py-1.5 outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground">
                <span className="size-4"><DropdownMenu.ItemIndicator><Check className="size-4" /></DropdownMenu.ItemIndicator></span>
                {issueLabel(key)}
                <span className="tnum ml-auto text-muted-foreground">{counts[key]}</span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Separator className="my-1 border-t" />
          {filter ? (
            <DropdownMenu.Item className="rounded-sm px-2.5 py-2 text-center outline-none data-highlighted:bg-accent" onSelect={() => onPick(null)}>
              清除异常筛选
            </DropdownMenu.Item>
          ) : <DropdownMenu.Label className="px-2.5 py-1.5 text-xs text-muted-foreground">按最新读数筛选，多项命中只算一台</DropdownMenu.Label>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
