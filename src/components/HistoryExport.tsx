import { useMemo, useState } from "react"
import { ArrowDownToLine, FileJson, Table2, X } from "lucide-react"
import { Dialog } from "radix-ui"

import { useDetailTimeline } from "@/components/DetailTimeline"
import { Button } from "@/components/ui/button"
import type { HistoryData } from "@/lib/history"
import { historyFile, historySlice } from "@/lib/history-export"

type Props = {
  id: number; name: string; data: HistoryData; latency: boolean; hidden: number[]
  restoreFocus: () => void
}
type Range = [number, number]
const stamp = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
})

function localTime(ms: number) {
  const offset = new Date(ms).getTimezoneOffset()
  return new Date(ms - offset * 60000).toISOString().slice(0, 19)
}

function bounds(data: HistoryData, latency: boolean): Range {
  let first = Infinity, last = -Infinity
  for (const p of latency ? data.ping : data.metrics) {
    first = Math.min(first, p.ts)
    last = Math.max(last, p.ts)
  }
  return [first * 1000, last * 1000]
}

export function HistoryExport(props: Props) {
  const link = useDetailTimeline()
  // 打开时固定本批历史和选区，后台刷新不改变预览行数或实际下载内容。
  const [{ data, latency, hidden, id, name, zoom, full }] = useState(() => ({
    data: props.data, latency: props.latency, hidden: props.hidden, id: props.id, name: props.name,
    zoom: link?.zoom, full: bounds(props.data, props.latency),
  }))
  const [scope, setScope] = useState(zoom ? "zoom" : "full")
  const [from, setFrom] = useState(() => localTime((zoom ?? full)[0]))
  const [to, setTo] = useState(() => localTime((zoom ?? full)[1]))
  const [format, setFormat] = useState<"csv" | "json">("csv")
  const [includeHidden, setIncludeHidden] = useState(false)
  const [failed, setFailed] = useState(false)
  const [start, end] = scope === "custom" ? [Date.parse(from), Date.parse(to)] : scope === "zoom" && zoom ? zoom : full
  const invalid = !Number.isFinite(start) || !Number.isFinite(end) ? "请填写起止时间"
    : start > end ? "结束时间不能早于开始时间"
    : scope === "custom" && (start < full[0] || end > full[1]) ? "请在已加载的时间范围内选择" : ""
  const slice = useMemo(() => historySlice(data, latency, [start, end], includeHidden ? [] : hidden),
    [data, latency, start, end, hidden, includeHidden])
  const count = slice.rows.length
  const lines = slice.series === "ping" ? new Set(slice.rows.map(p => p.task_id)).size : 0
  const error = invalid || (!count ? "当前范围没有可导出的记录" : failed ? "文件生成失败，请重试" : "")

  function save() {
    try {
      const content = historyFile({ id, name, data }, slice, format)
      const type = format === "csv" ? "text/csv" : "application/json"
      const url = URL.createObjectURL(new Blob([content], { type: type + ";charset=utf-8" }))
      const link = document.createElement("a")
      link.download = `Monitor-M-${id}-${slice.series}-${start / 1000}-${end / 1000}.${format}`
      link.href = url
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      link.click()
      setFailed(false)
    } catch { setFailed(true) }
  }

  return (
    <Dialog.Content data-history-export="" className="compare-panel" style={{ maxWidth: 500 }}
      onCloseAutoFocus={e => { e.preventDefault(); props.restoreFocus() }}>
      <div className="flex shrink-0 items-center gap-3 border-b px-4 py-3 sm:px-6">
        <div className="mr-auto min-w-0">
          <Dialog.Title className="text-base font-semibold sm:text-lg">导出历史数据</Dialog.Title>
          <Dialog.Description className="mt-1 flex gap-1 text-xs text-muted-foreground">
            <span className="truncate">{name}</span><span className="shrink-0">· {latency ? "网络延迟" : "资源"}</span>
          </Dialog.Description>
        </div>
        <Dialog.Close asChild><Button variant="ghost" size="icon-sm" aria-label="关闭导出"><X /></Button></Dialog.Close>
      </div>
      <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-4 py-5 text-sm sm:px-6">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">时间范围</span>
            <div className="flex gap-1" role="group" aria-label="时间范围">
              {[["full", "整个窗口"], ["zoom", "当前选区"], ["custom", "自定义"]].map(([key, label]) =>
                (key !== "zoom" || zoom) && <Button key={key} size="xs" data-export-range={key} aria-pressed={scope === key}
                  variant={scope === key ? "default" : "ghost"} onClick={() => setScope(key)}>{label}</Button>)}
            </div>
          </div>
          <p className="tnum text-xs text-muted-foreground">{scope === "custom" && "本地时间 · "}{stamp.formatRange(...(scope === "zoom" && zoom ? zoom : full))}</p>
          {scope === "custom" && (["开始", "结束"] as const).map((label, i) => (
            <label key={label} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{label}
              <input type="datetime-local" step="1" min={localTime(full[0])} max={localTime(full[1])}
                className="tnum h-9 min-w-0 max-w-full flex-1 rounded-md border bg-background px-2 text-sm text-foreground dark:scheme-dark"
                value={i ? to : from} onChange={e => (i ? setTo : setFrom)(e.target.value)} />
            </label>
          ))}
        </div>
        {latency && data.ping.some(p => hidden.includes(p.task_id)) && (
          <label className="flex items-center gap-2 text-xs"><input className="accent-foreground" type="checkbox" checked={includeHidden}
            onChange={e => setIncludeHidden(e.target.checked)} />包含已隐藏的线路</label>
        )}
        <div className="space-y-2">
          <p className="font-medium">文件格式</p>
          <div className="grid grid-cols-2 gap-2">
            {(["csv", "json"] as const).map(key => (
              <button type="button" key={key} data-export-format={key} aria-pressed={format === key} onClick={() => setFormat(key)}
                className="flex items-center gap-2.5 rounded-lg border p-3 text-left hover:bg-muted/50 aria-pressed:border-foreground aria-pressed:bg-muted/40">
                {key === "csv" ? <Table2 className="size-4 shrink-0" /> : <FileJson className="size-4 shrink-0" />}
                <span className="font-medium">{key.toUpperCase()}<span className="mt-0.5 block text-xs font-normal text-muted-foreground">{key === "csv" ? "电子表格" : "结构化数据"}</span></span>
              </button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {latency ? "使用削峰前的延迟，保留无响应记录。" : "保留零值，缺测字段" + (format === "csv" ? "留空。" : "为 null。")}
            {format === "csv" ? "文件含 UTC 时间和秒级时间戳。" : "时间戳单位为秒。"}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3 sm:px-6">
        <span role="status" className="tnum text-xs text-muted-foreground">{error || (latency ? lines + " 条线路 · " : "") + count.toLocaleString("zh-CN") + " 行"}</span>
        <Button size="sm" data-save-history="" onClick={save} disabled={!!invalid || !count}><ArrowDownToLine />下载 {format.toUpperCase()}</Button>
      </div>
    </Dialog.Content>
  )
}
