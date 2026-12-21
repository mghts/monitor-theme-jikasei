import { useState } from "react"
import { ArrowDownToLine, CalendarClock, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Circle, List, Search, X } from "lucide-react"
import { Dialog } from "radix-ui"

import { Country } from "@/components/NodeCard"
import { Button } from "@/components/ui/button"
import type { Node } from "@/lib/api"
import { cny, type Budget } from "@/lib/money"
import { localDay, matchesRenewal, pendingTotal, renewalCsv, renewalMonth, renewalLabels, renewalRows, type RenewalFilter, type RenewalRow } from "@/lib/renewals"

const storageKey = "jikasei:renewals:v1"
const filters = Object.keys(renewalLabels) as RenewalFilter[]

function readMarks() {
  const marks = new Map<number, string>()
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey) ?? "[]")
    if (Array.isArray(entries)) {
      for (const pair of entries) {
        if (Array.isArray(pair) && Number.isSafeInteger(pair[0]) && pair[0] > 0 && typeof pair[1] === "string") {
          marks.set(pair[0], pair[1])
        }
      }
    }
  } catch { /* 浏览器禁用存储时，仍可在当前页面操作。 */ }
  return marks
}

function download(rows: RenewalRow[]) {
  const url = URL.createObjectURL(new Blob([renewalCsv(rows)], { type: "text/csv;charset=utf-8" }))
  const link = document.createElement("a")
  link.download = "Monitor-M-费用与续费.csv"
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

type Props = {
  nodes: Node[]
  budget: Budget
  rates: Record<string, number>
  fxHint: string
}

export function RenewalDialog(props: Props) {
  const [marks, setMarks] = useState(readMarks)
  const [temporary, setTemporary] = useState(false)
  function toggle(row: RenewalRow) {
    if (!row.date) return
    const next = new Map(marks)
    if (row.done) next.delete(row.node.id)
    else next.set(row.node.id, row.date)
    setMarks(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify([...next]))
      setTemporary(false)
    } catch { setTemporary(true) }
  }
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button variant="ghost" size="xs" data-renewals="" className="tap tap-8 ml-auto gap-1.5 text-muted-foreground">
          <CalendarClock aria-hidden="true" />费用与续费
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-[79] bg-black/40" />
        <Dialog.Content data-renewal-panel="" className="renewal-panel summary-cards">
          <RenewalContent {...props} marks={marks} toggle={toggle} />
          <p role="status" className="shrink-0 border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:px-6">
            {temporary ? "浏览器无法保存，标记仅在当前页面有效。" : "处理标记仅保存在此浏览器，可再次点击撤销。"}不会扣款或修改到期日。
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Metric({ label, value, note }: { label: string; value: number | null; note: string }) {
  return (
    <div className="min-w-0" data-renewal-metric={label}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="tnum my-1 text-base font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-xl" data-readout="budget">
        {value === null ? "—" : "≈" + cny(value)}
      </div>
      <div className="text-xs text-muted-foreground">{note}</div>
    </div>
  )
}

function dueText(days: number | null) {
  if (days === null) return "无到期日"
  if (days < 0) return `已过期 ${-days} 天`
  return days === 0 ? "今天到期" : `剩余 ${days} 天`
}

const columns = "grid items-center gap-x-3 px-4 sm:px-6 md:grid-cols-[minmax(0,1.7fr)_1fr_1fr_1fr_1fr_6rem]"

type EntryProps = { row: RenewalRow; toggle: (row: RenewalRow) => void }

function MarkButton({ row, toggle }: EntryProps) {
  const { node, done } = row
  return (
    <Button size="xs" variant={done ? "secondary" : "outline"} className="h-8 w-full md:w-auto"
      aria-pressed={done} aria-label={`${node.name}，${done ? "撤销本期处理" : "标记本期已处理"}`}
      onClick={() => toggle(row)}>
      {done ? <Check /> : <Circle className="text-muted-foreground" />}{done ? "已处理" : "标为已处理"}
    </Button>
  )
}

function Entry({ row, toggle }: EntryProps) {
  const { node, date, days, done, currency, monthly, renewal, reason, cycle } = row
  const tone = done || days === null ? undefined : days < 3 ? "expiry-urgent" : days < 7 ? "expiry-warn" : undefined
  return (
    <li data-renewal-node={node.id} className={`${columns} tnum grid-cols-3 gap-y-3 border-b py-3 text-xs [overflow-wrap:anywhere] hover:bg-muted/30 sm:text-sm`}>
      <div className="col-span-2 flex min-w-0 items-center gap-2 md:col-span-1">
        <Country node={node} />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium" title={node.name}>{node.name}</div>
          <div className="mt-0.5 truncate text-xs text-muted-foreground">{node.group || "未分组"}</div>
        </div>
      </div>
      <div className="text-right md:text-left">
        <div data-readout={tone} className="font-medium">{node.billing_cycle === "once" ? "无需续费" : dueText(days)}</div>
        {date && <div className="mt-0.5 text-xs text-muted-foreground">{date !== node.expires_at && "预计 "}{date}</div>}
      </div>
      <div className="text-left md:text-right">
        <div>{node.price ? (currency === "CNY" ? cny(node.price) : `${node.price.toFixed(2)} ${currency || "币种未填"}`) : "未填价格"}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">{cycle}</div>
      </div>
      <div className="text-center md:text-right">
        <div className="mb-0.5 text-xs text-muted-foreground md:hidden">月均费用</div>
        {monthly === null ? <span className="text-muted-foreground">{reason === "缺少汇率" ? reason : "—"}</span> : cny(monthly)}
      </div>
      <div className="text-right">
        <div className="mb-0.5 text-xs text-muted-foreground md:hidden">下期估算</div>
        {renewal === null ? "—" : cny(renewal)}
      </div>
      <div className="col-span-3 text-right md:col-span-1">
        {date ? <MarkButton row={row} toggle={toggle} /> : <span className="hidden text-muted-foreground md:inline">—</span>}
      </div>
    </li>
  )
}

type SearchProps = { query: string; onQuery: (value: string) => void }

function SearchExport({ query, onQuery, visible }: SearchProps & { visible: RenewalRow[] }) {
  return (
    <>
      <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border px-2 text-sm focus-within:ring-1 focus-within:ring-ring md:max-w-44">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input type="search" aria-label="搜索节点或分组" placeholder="节点或分组" value={query}
          onChange={event => onQuery(event.target.value)} className="w-full min-w-0 bg-transparent outline-none max-sm:text-base" />
      </label>
      <Button size="sm" variant="outline" disabled={!visible.length} onClick={() => download(visible)} data-renewal-export="">
        <ArrowDownToLine />导出 CSV
      </Button>
    </>
  )
}

function RenewalContent({ nodes, budget, rates, fxHint, marks, toggle }: Props & {
  marks: ReadonlyMap<number, string>
  toggle: (row: RenewalRow) => void
}) {
  const [calendar, setCalendar] = useState(false)
  const [filter, setFilter] = useState<RenewalFilter>("all")
  const [query, setQuery] = useState("")
  const rows = renewalRows(nodes, rates, marks)
  const needle = query.trim().toLowerCase()
  const found = needle ? rows.filter(({ node }) => `${node.name} ${node.group || "未分组"}`.toLowerCase().includes(needle)) : rows
  const visible = found.filter(row => matchesRenewal(row, filter))
  const { monthly, monthlyCount } = budget
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b px-4 py-3 sm:px-6">
        <Dialog.Title className="text-base font-semibold sm:text-lg">费用与续费</Dialog.Title>
        <Dialog.Description className="text-xs text-muted-foreground max-sm:sr-only">当前范围 {nodes.length} 台</Dialog.Description>
        <div role="group" aria-label="续费视图" className="ml-auto flex rounded-md bg-muted p-0.5">
          {([false, true] as const).map(value => (
            <Button key={String(value)} variant="ghost" size="xs" aria-pressed={calendar === value}
              data-renewal-view={value ? "calendar" : "list"} onClick={() => setCalendar(value)}
              className="h-8 px-2 aria-pressed:bg-card aria-pressed:shadow-sm">
              {value ? <CalendarDays className="max-sm:hidden" /> : <List className="max-sm:hidden" />}
              {value ? "日历" : "清单"}
            </Button>
          ))}
        </div>
        <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="关闭费用与续费"><X /></Button></Dialog.Close>
      </div>
      {calendar ? <RenewalCalendar rows={found} query={query} onQuery={setQuery} toggle={toggle} /> : (
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <div className="grid grid-cols-2 gap-y-4 border-b px-4 py-4 sm:px-6 md:grid-cols-4 md:py-5 [&>div:nth-child(even)]:border-l [&>div:nth-child(even)]:pl-3 [&>div:nth-child(odd)]:pr-2 md:[&>div+div]:border-l md:[&>div+div]:px-5">
            <Metric label="月度预算" value={monthly} note={`${monthlyCount} / ${nodes.length} 台计费`} />
            <Metric label="年化预算" value={monthly === null ? null : monthly * 12} note="月度预算 × 12" />
            {(["week", "month"] as const).map(key => {
              const { count, amount, omitted } = pendingTotal(rows, key)
              return <Metric key={key} label={renewalLabels[key] + "待续费"} value={amount}
                note={`${count} 台${omitted ? ` · ${omitted} 台未计价` : " · 按整期估算"}`} />
            })}
          </div>
          <div className="sticky top-0 z-10 bg-card [@media(max-height:480px)]:static">
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 sm:px-6">
              <div role="group" aria-label="续费筛选" className="flex w-full gap-1 overflow-x-auto max-[480px]:justify-between md:mr-auto md:w-auto">
                {filters.map(key => (
                  <Button key={key} size="xs" variant={filter === key ? "secondary" : "ghost"} className="h-8 max-[480px]:h-11 max-[480px]:grow max-[480px]:flex-col max-[480px]:gap-0 max-[480px]:px-1"
                    aria-pressed={filter === key} data-renewal-filter={key} onClick={() => setFilter(key)}>
                    {renewalLabels[key]} <span className="tnum text-muted-foreground">{found.filter(row => matchesRenewal(row, key)).length}</span>
                  </Button>
                ))}
              </div>
              <SearchExport query={query} onQuery={setQuery} visible={visible} />
            </div>
            <div className={`${columns} hidden border-b bg-muted/40 py-2 text-xs text-muted-foreground md:grid`}>
              <span>节点</span><span>到期时间</span><span className="text-right">周期价格</span>
              <span className="text-right">月均费用</span><span className="text-right">下期估算</span><span className="text-right">本期处理</span>
            </div>
          </div>
          <ul>{visible.map(row => <Entry key={row.node.id} row={row} toggle={toggle} />)}</ul>
          {!visible.length && <p role="status" className="border-b py-10 text-center text-sm text-muted-foreground">当前条件下没有节点</p>}
          <div className="space-y-1 px-4 py-3 text-xs leading-relaxed text-muted-foreground sm:px-6">
            <p>预算按首页筛选范围计算。待续费只计今天至对应天数内的下一期，排除已过期和已处理的节点。</p>
            {fxHint && <p className="[overflow-wrap:anywhere]">{fxHint}</p>}
          </div>
        </div>
      )}
    </>
  )
}

const states = [
  { label: "待续费", color: "bg-[var(--summary-rx)]" },
  { label: "已过期", color: "bg-[var(--summary-expiry-urgent)]" },
  { label: "已处理", color: "bg-muted-foreground/50" },
]

function statusOf(row: RenewalRow) {
  return row.done ? states[2] : matchesRenewal(row, "expired") ? states[1] : states[0]
}

function monthTitle(month: string) {
  return `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`
}

function RenewalCalendar({ rows, query, onQuery, toggle }: SearchProps & { rows: RenewalRow[]; toggle: EntryProps["toggle"] }) {
  const today = localDay()
  const current = today.slice(0, 7)
  const [month, setMonth] = useState(current)
  const [selected, setSelected] = useState<string | null>(null)
  const { dates, offset, entries, byDate, previous, next } = renewalMonth(rows, month)
  const months = [...new Set([month, current, ...rows.flatMap(row => row.date ? [row.date.slice(0, 7)] : [])])].sort()
  const visible = selected ? byDate.get(selected) ?? [] : entries
  const { amount, count, omitted } = pendingTotal(visible, "calendar")

  function changeMonth(value: string) {
    setMonth(value)
    setSelected(null)
  }

  return (
    <div data-renewal-calendar="" className="tnum min-h-0 overflow-y-auto overscroll-contain md:grid md:grid-cols-[44%_1fr]">
      <section aria-label="续费日历" className="border-b px-3 py-3 sm:px-6 md:border-r md:border-b-0 md:py-5">
        <div className="mb-3 flex items-center gap-1">
          <label className="relative mr-auto flex items-center gap-1 rounded-sm text-sm font-semibold focus-within:ring-2 focus-within:ring-ring sm:text-base">
            {monthTitle(month)}<ChevronDown className="size-3.5 text-muted-foreground" />
            <select aria-label="跳转到期月份" className="absolute inset-0 w-full cursor-pointer opacity-0"
              value={month} onChange={event => changeMonth(event.target.value)}>
              {months.map(value => <option key={value} value={value}>{monthTitle(value)}</option>)}
            </select>
          </label>
          <Button variant="ghost" size="icon-sm" aria-label="上个月" disabled={!previous} onClick={() => previous && changeMonth(previous)}><ChevronLeft /></Button>
          <Button variant="outline" size="xs" className="h-8" onClick={() => changeMonth(current)}>本月</Button>
          <Button variant="ghost" size="icon-sm" aria-label="下个月" disabled={!next} onClick={() => next && changeMonth(next)}><ChevronRight /></Button>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {Array.from("一二三四五六日", label => <span key={label} className="pb-1 text-muted-foreground">{label}</span>)}
          {dates.map((date, i) => {
            const items = byDate.get(date) ?? []
            const active = date === selected
            const markers = states.filter(state => items.some(row => statusOf(row) === state))
            const label = [date, ...markers.map(state => state.label + " " + items.filter(row => statusOf(row) === state).length + " 台")].join("，")
            return (
              <button key={date} data-renewal-date={date} style={i ? undefined : { gridColumnStart: offset + 1 }}
                title={label} aria-label={label} aria-pressed={active} aria-current={date === today ? "date" : undefined}
                disabled={!items.length && !active} onClick={() => setSelected(active ? null : date)}
                className="flex h-10 min-w-0 flex-col items-center justify-center gap-1 rounded-md bg-muted/60 font-semibold outline-offset-1 enabled:hover:bg-accent disabled:bg-transparent disabled:font-normal disabled:text-muted-foreground aria-pressed:ring-1 aria-pressed:ring-foreground aria-[current=date]:underline aria-[current=date]:underline-offset-2 sm:h-12 sm:text-sm">
                {i + 1}
                <span className="flex h-1 gap-0.5" aria-hidden="true">
                  {markers.map(state => <span key={state.label} className={`size-1 rounded-full ${state.color}`} />)}
                </span>
              </button>
            )
          })}
        </div>
        <div className="mt-3 flex justify-center gap-4 border-t pt-3 text-xs text-muted-foreground">
          {states.map(state => <span key={state.label} className="flex items-center gap-1.5"><span className={`size-1.5 rounded-full ${state.color}`} />{state.label}</span>)}
        </div>
      </section>
      <section className="min-w-0 px-4 py-3 sm:px-6 md:min-h-[29.25rem] md:py-5">
        <div className="mb-4 flex items-center justify-between gap-2">
          <SearchExport query={query} onQuery={onQuery} visible={visible} />
        </div>
        <div aria-live="polite" className="border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              {selected ? `${Number(month.slice(5))} 月 ${Number(selected.slice(-2))} 日` : "全月到期"} · {visible.length} 台
              {selected && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setSelected(null)}>查看全月</Button>}
            </h3>
            <span data-calendar-amount="" data-readout="budget" className="min-w-0 text-base font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-lg">
              {amount === null ? "—" : "≈" + cny(amount)}
            </span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">待续费 {count} 台 · 按整期估算{omitted > 0 && ` · ${omitted} 台未计价`}</div>
        </div>
        <ul key={selected ?? month} className="divide-y md:max-h-80 md:overflow-y-auto">
          {visible.map(row => (
            <li key={row.node.id} data-renewal-node={row.node.id} className="flex items-center gap-2 py-3 text-sm min-[900px]:py-2.5">
              <Country node={row.node} />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={row.node.name}>{row.node.name}</div>
                <div className="mt-1 text-xs text-muted-foreground" data-readout={matchesRenewal(row, "expired") ? "expiry-urgent" : undefined}>
                  {row.date !== row.node.expires_at && "预计 "}{row.date?.slice(5)} · {row.done ? "已处理" : dueText(row.days)}
                </div>
              </div>
              <div className="max-w-[42%] shrink-0 text-right [overflow-wrap:anywhere] min-[900px]:flex min-[900px]:max-w-[56%] min-[900px]:items-center min-[900px]:gap-4">
                <div className="mb-1 min-w-0 text-xs font-medium min-[900px]:mb-0 min-[900px]:text-sm">{row.renewal === null ? row.reason : cny(row.renewal)}</div>
                <MarkButton row={row} toggle={toggle} />
              </div>
            </li>
          ))}
        </ul>
        {!visible.length && <p role="status" className="py-8 text-center text-sm text-muted-foreground">所选范围没有到期节点</p>}
      </section>
    </div>
  )
}
