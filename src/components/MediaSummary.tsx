import { createContext, useContext, useState, type ReactNode } from "react"
import { CircleCheck, CircleHelp, CircleMinus, Clock3, Info } from "lucide-react"

import { dateTime, homeRows, reading, services, type Overview, type Sample } from "@/lib/diagnostics"
import { useDiagnostics } from "@/lib/use-diagnostics"

const Context = createContext<Overview | null>(null)

export function MediaProvider({ privacy, authed, children }: { privacy: boolean; authed: boolean; children: ReactNode }) {
  const data = useDiagnostics<Overview>(privacy ? null : "/diagnostics", authed)
  return <Context.Provider value={data}>{children}</Context.Provider>
}

const icons = {
  ok: [CircleCheck, "text-emerald-600 dark:text-emerald-400"],
  bad: [CircleMinus, "text-rose-600 dark:text-rose-400"],
  pending: [Clock3, "text-amber-600 dark:text-amber-400"],
  unknown: [CircleHelp, "text-muted-foreground"],
  info: [Info, "text-sky-600 dark:text-sky-400"],
} as const

export function StatusIcon({ sample }: { sample: Sample }) {
  const [Icon, color] = icons[reading(sample).tone]
  return <Icon aria-hidden className={"size-3.5 shrink-0 " + color} />
}

const short: Record<string, string> = {
  netflix_cdn: "Netflix CDN", youtube: "YouTube", prime: "Prime Video", instagram: "Instagram",
  iqiyi: "iQiyi", wikipedia: "Wikipedia", google: "Google", bing: "Bing", copilot: "Copilot",
}

export function MediaSummary({ id, span }: { id: number; span?: number }) {
  const data = useContext(Context)
  const [opened, setOpened] = useState("")
  const rows = homeRows(data, id)
  if (!data || !rows.length) return null
  const region = data.show_region === true
  const lines = rows.map(({ mode, items }) => {
    let detail = ""
    const badges = items.map(({ key, family, sample }) => {
      const { text, hint } = reading(sample, region, true, key)
      const time = sample.at ? dateTime(sample.at) : ""
      const label = [services[key], "IPv" + family, text, hint, time].filter(Boolean).join(" · ")
      const tag = family + key
      if (opened === tag) detail = label
      return (
        <button key={tag} type="button" title={label} aria-label={label} aria-expanded={opened === tag}
          className="inline-flex min-h-6 max-w-full items-center gap-1 rounded-md bg-muted/70 px-1.5 text-[11px] hover:bg-muted aria-expanded:ring-1 aria-expanded:ring-border"
          onClick={event => { event.stopPropagation(); setOpened(opened === tag ? "" : tag) }}
          onBlur={event => { if (!event.currentTarget.closest("[data-media-summary]")?.contains(event.relatedTarget)) setOpened("") }}
          onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") setOpened("") }}>
          <StatusIcon sample={sample} />
          <span className="truncate">{short[key] ?? services[key]}</span>
          {data.display === "prefer4" && family === 6 && <span className="text-muted-foreground">v6</span>}
          {region && !sample.error && !sample.confirming && typeof sample.result?.region === "string" &&
            <span className="font-medium">{sample.result.region}</span>}
        </button>
      )
    })
    return (
      <div key={mode} className="flex flex-wrap items-center gap-1">
        {data.display === "both" && <span className="mr-1 text-[11px] text-muted-foreground">IPv{mode}</span>}
        {badges}
        {detail && <p role="status" className="basis-full py-1 text-xs leading-5 text-muted-foreground wrap-anywhere">{detail}</p>}
      </div>
    )
  })
  return span
    ? <tr data-media-summary=""><td colSpan={span} className="space-y-1 px-3 pb-2">{lines}</td></tr>
    : <div data-media-summary="" className="mt-3 space-y-1 border-t pt-3">{lines}</div>
}
