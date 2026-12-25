import { useState } from "react"
import { RefreshCw } from "lucide-react"

import { StatusIcon } from "@/components/MediaSummary"
import { api, ApiError } from "@/lib/api"
import { attributes, dateTime, describe, qualityChanges, qualityRows, reading, services, sources, type Kind, type Report, type Sample } from "@/lib/diagnostics"

function RunButton({ id, online }: { id: number; online: boolean }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  async function run() {
    if (busy) return
    setBusy(true)
    setMessage("")
    try {
      const result = await api<{ queued: number[] }>("/diagnostics/run", {
        method: "POST", body: JSON.stringify({ ids: [id] }),
      })
      setMessage(result.queued.includes(id) ? "已排队，页面每分钟自动刷新" : "任务未排队")
    } catch (error) {
      setMessage(error instanceof ApiError && error.status === 400
        ? "未排队，请检查节点是否忙碌、在线及 Agent 版本"
        : "提交失败，请检查登录状态和网络")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
      <span role="status" className="text-muted-foreground">{message}</span>
      <button type="button" onClick={run} disabled={!online || busy} title="重新检测此节点所有已启用的项目"
        className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 hover:bg-muted disabled:opacity-50">
        <RefreshCw className="size-3.5" />{!online ? "节点离线" : busy ? "提交中…" : "重新检测"}
      </button>
    </div>
  )
}

function Result({ name, site, sample, quality, showTime, showDns }: {
  name: string; site: string; sample: Sample; quality: boolean; showTime: boolean; showDns: boolean
}) {
  const { text, hint } = reading(sample, !quality, showDns, site)
  const latest = sample.attempt?.result ?? (sample.error ? null : sample.result)
  const fields = quality && latest ? [...qualityRows(latest), ...attributes(latest)] : []
  const timestamp = sample.attempt?.at ?? sample.at
  return (
    <article className="min-w-0 rounded-lg border bg-card p-3 wrap-anywhere">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-medium">{name}</h4>
        <StatusIcon sample={sample} />
      </div>
      <p className="mt-1.5 leading-5">{text}</p>
      {hint && <p className="leading-5 text-muted-foreground">{hint}</p>}
      {fields.length > 0 && (
        <dl className="mt-2 space-y-1.5 border-t pt-2">
          {fields.map(([key, value]) => (
            <div key={key} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{key}</dt>
              <dd className={value === "已命中" || value === "未连通" ? "text-right text-rose-600 dark:text-rose-400"
                : value === "已连通" ? "text-right text-emerald-700 dark:text-emerald-400" : "text-right"}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {showTime && timestamp > 0 && <p className="mt-2 text-[11px] text-muted-foreground">{sample.error && !sample.attempt && "上次有效 · "}{dateTime(timestamp)}</p>}
    </article>
  )
}

export function DiagnosticsPanel({ report, kind, id, online, authed }: {
  report: Report; kind: Kind; id: number; online: boolean; authed: boolean
}) {
  const [preferred, setPreferred] = useState(4)
  const quality = kind === "quality"
  const names = quality ? sources : services
  const showTime = report.show_time !== false
  const showDns = report.show_dns !== false
  const updated = quality ? report.quality_at : report.media_at
  const changes = report.enabled.history === true && Array.isArray(report.changes)
    ? report.changes.filter(c => c?.kind === kind && Object.hasOwn(names, c.key)) : []
  const families = [4, 6].filter(n => report.families?.[n]?.[kind] || changes.some(c => c.family === n))
  const family = families.includes(preferred) ? preferred : families[0]
  const row = report.families?.[family]
  const readings = row?.[kind] ?? {}
  const entries = Object.entries(names).filter(([key]) => readings[key])
  const history = changes.filter(c => c.family === family)
  return (
    <section data-diagnostics={kind} className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center gap-3">
        {families.length > 0 && (
          <div className="inline-flex rounded-lg bg-muted p-1" role="group" aria-label="检测协议">
            {families.map(n => (
              <button key={n} type="button" aria-pressed={family === n} onClick={() => setPreferred(n)}
                className="rounded-md px-3 py-1.5 text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm">
                IPv{n}
              </button>
            ))}
          </div>
        )}
        {showTime && <span className="text-muted-foreground">最近检测 · {dateTime(updated)}</span>}
        {authed && <RunButton key={id + "-" + updated} id={id} online={online} />}
      </div>
      {quality && authed && typeof row?.ip === "string" && row.ip && (
        <p className="wrap-anywhere">出口 IP · <code>{row.ip}</code></p>
      )}
      {entries.length ? (
        <>
          <div className={quality ? "grid items-start gap-3 sm:grid-cols-2" : "grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"}>
            {entries.map(([key, name]) => (
              <Result key={key} site={key} name={name} sample={readings[key]} quality={quality} showTime={showTime} showDns={showDns} />
            ))}
          </div>
          <p className="leading-5 text-muted-foreground">
            {quality ? "黑名单仅检测 IPv4。TCP 25 仅测试出站连接，无法保证邮件投递。" :
              "网页可达、片目可见或地区观测均无法保证实际播放。" + (showDns ? "DNS 提示仅供参考。" : "")}
          </p>
        </>
      ) : <p role="status" className="rounded-lg border border-dashed py-8 text-center text-muted-foreground">暂无检测结果</p>}
      {report.enabled.history === true && (
        <details key={kind + family} className="rounded-lg border">
          <summary className="cursor-pointer px-4 py-3 font-medium">变化记录 · {history.length}</summary>
          {history.length === 0 && <p className="px-4 pb-3 text-muted-foreground">本次返回的记录中暂无变化</p>}
          {history.map((c, index) => (
            <div key={index} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t px-4 py-3 leading-5 wrap-anywhere">
              <span className="text-muted-foreground">{dateTime(c.ts)}</span>
              <span className="font-medium">{names[c.key]}</span>
              <span>{describe(c.before, quality, true, c.key)} → {describe(c.after, quality, true, c.key)}</span>
              {quality && qualityChanges(c.before, c.after).map(line => <span key={line} className="basis-full">{line}</span>)}
            </div>
          ))}
        </details>
      )}
    </section>
  )
}
