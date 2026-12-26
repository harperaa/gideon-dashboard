"use client"

// The diagrams of the docs page: plain SVG drawn from the theme's colours, nothing loaded.
// Each has a title and a description that says the same in words.
import { useId } from "react"
import { useT } from "@/components/i18n"
import { STAGE_COLORS, STAGE_ICONS } from "@/components/sessions/stages"
import { DIAGRAM_TEXT, type DiagramId } from "@/lib/docs/guide"
import type { Text } from "@/lib/docs/types"
import { ATTACK_STAGES, STAGE_LABELS, type Stage } from "@/lib/threads/stages"

const T = DIAGRAM_TEXT

function Diagram({ title, desc, width, height, children }: { title: Text; desc: Text; width: number; height: number; children: (arrow: string) => React.ReactNode }) {
  const t = useT()
  const id = useId()
  return (
    // Scrolls sideways where it doesn't fit, so that the text stays readable.
    <div className="overflow-x-auto rounded-lg border bg-card p-3" tabIndex={0} role="group" aria-label={t(title[0])}>
      <svg role="img" aria-labelledby={`${id}-t ${id}-d`} viewBox={`0 0 ${width} ${height}`} className="mx-auto block h-auto w-full" style={{ minWidth: width * 0.8, maxWidth: width * 1.1 }}>
        <title id={`${id}-t`}>{t(title[0])}</title>
        <desc id={`${id}-d`}>{t(desc[0])}</desc>
        <defs>
          <marker id={`${id}-a`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0L8 4L0 8Z" className="fill-muted-foreground" />
          </marker>
        </defs>
        {children(`url(#${id}-a)`)}
      </svg>
    </div>
  )
}

/** Text in a diagram, in the reader's language. */
function Label({ x, y, text, className = "fill-muted-foreground text-[11px]", anchor = "middle" }: { x: number; y: number; text: Text; className?: string; anchor?: "start" | "middle" }) {
  const t = useT()
  return <text x={x} y={y} textAnchor={anchor} className={className}>{t(text[0])}</text>
}

function Box({ x, y, w = 142, h = 56, title, sub, color, dashed }: { x: number; y: number; w?: number; h?: number; title: Text; sub?: Text; color?: string; dashed?: boolean }) {
  const mid = y + h / 2
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={8} className="fill-muted stroke-border" style={color ? { stroke: color } : undefined} strokeWidth={1.5} strokeDasharray={dashed ? "5 4" : undefined} />
      <Label x={x + w / 2} y={sub ? mid - 3 : mid + 4} text={title} className="fill-foreground text-[13px] font-medium" />
      {sub && <Label x={x + w / 2} y={mid + 14} text={sub} />}
    </g>
  )
}

function Arrow({ d, end, dashed }: { d: string; end: string; dashed?: boolean }) {
  return <path d={d} fill="none" className="stroke-muted-foreground" strokeWidth={1.5} strokeDasharray={dashed ? "5 4" : undefined} markerEnd={end} />
}

function FlowDiagram() {
  return (
    <Diagram title={T.flowTitle} desc={T.flowDesc} width={900} height={262}>
      {(a) => (
        <>
          <Box x={4} y={6} title={T.attacker} sub={T.attackerSub} color="var(--sev-critical)" />
          <Arrow d="M146 34H190" end={a} />
          <Box x={192} y={6} title={T.service} sub={T.serviceSub} />
          <Arrow d="M334 34H378" end={a} />
          <Box x={380} y={6} title={T.event} sub={T.eventSub} />
          <Arrow d="M522 34H566" end={a} />
          <Box x={568} y={6} title={T.session} sub={T.sessionSub} />
          <Arrow d="M710 34H752" end={a} />

          <Arrow d="M451 62V142" end={a} />
          <Box x={380} y={144} title={T.artifact} sub={T.artifactSub} />
          <Arrow d="M522 164C545 164 545 131 566 131" end={a} />
          <Arrow d="M522 180C545 180 545 228 566 228" end={a} dashed />
          <Arrow d="M639 62V101" end={a} />
          <Box x={568} y={103} title={T.analysis} sub={T.analysisSub} />
          <Box x={568} y={200} title={T.detonation} sub={T.detonationSub} dashed />
          <Arrow d="M710 131H752" end={a} />
          <Arrow d="M710 228H752" end={a} dashed />

          <Box x={754} y={6} h={250} title={T.dashboard} sub={T.dashboardSub} color="var(--chart-1)" />
        </>
      )}
    </Diagram>
  )
}

function StageNode({ stage, x }: { stage: Stage; x: number }) {
  const t = useT()
  const Icon = STAGE_ICONS[stage]
  const words = t(STAGE_LABELS[stage]).split(" ")
  // Two lines at most: English names are too long for one.
  const cut = Math.ceil(words.length / 2)
  const lines = words.length > 1 ? [words.slice(0, cut).join(" "), words.slice(cut).join(" ")] : words
  return (
    <g data-stage={stage}>
      <circle cx={x} cy={52} r={20} className="fill-muted" style={{ stroke: STAGE_COLORS[stage] }} strokeWidth={2} />
      <Icon x={x - 9} y={43} width={18} height={18} style={{ color: STAGE_COLORS[stage] }} aria-hidden />
      {lines.map((line, i) => (
        <text key={i} x={x} y={90 + i * 14} textAnchor="middle" className="fill-foreground text-[12px]">{line}</text>
      ))}
    </g>
  )
}

function StagesDiagram() {
  const at = (i: number) => 52 + i * 98
  const last = ATTACK_STAGES.length
  return (
    <Diagram title={T.stagesTitle} desc={T.stagesDesc} width={900} height={146}>
      {(a) => (
        <>
          <Label x={at(0) - 40} y={16} text={T.attackerSteps} anchor="start" />
          {ATTACK_STAGES.map((s, i) => (
            <g key={s}>
              {i > 0 && <Arrow d={`M${at(i - 1) + 22} 52H${at(i) - 23}`} end={a} />}
              <StageNode stage={s} x={at(i)} />
            </g>
          ))}
          <path d={`M${at(last) - 49} 8V138`} className="stroke-border" strokeWidth={1.5} strokeDasharray="4 4" />
          <Label x={at(last)} y={16} text={T.analystStep} />
          <StageNode stage="verdict" x={at(last)} />
          <Label x={at(ATTACK_STAGES.indexOf("execute"))} y={128} text={T.nearest} />
        </>
      )}
    </Diagram>
  )
}

function StageChoiceDiagram() {
  return (
    <Diagram title={T.choiceTitle} desc={T.choiceDesc} width={820} height={196}>
      {(a) => (
        <>
          <Box x={4} y={44} w={110} title={T.oneEvent} />
          <Arrow d="M114 72H160" end={a} />
          <Box x={162} y={44} w={172} title={T.known} color="var(--chart-1)" />
          <Arrow d="M334 62C365 62 365 30 398 30" end={a} />
          <Label x={362} y={26} text={T.yes} />
          <Arrow d="M334 82C365 82 365 114 398 114" end={a} />
          <Label x={362} y={128} text={T.no} />
          <Box x={400} y={6} w={186} h={48} title={T.useLogged} />
          <Box x={400} y={90} w={186} h={48} title={T.useRules} />
          <Arrow d="M586 30C612 30 612 62 636 62" end={a} />
          <Arrow d="M586 114C612 114 612 82 636 82" end={a} />
          <Box x={638} y={44} w={178} title={T.eventStages} color="var(--stage-execute)" />
          <Label x={727} y={158} text={T.always} />
          <Label x={727} y={174} text={T.alwaysSub} />
          <Arrow d="M727 144V102" end={a} dashed />
        </>
      )}
    </Diagram>
  )
}

/** A session with its events as dots. */
function SessionBox({ x, y, title, note, note2, dots }: { x: number; y: number; title: Text; note?: Text; note2?: Text; dots: number }) {
  return (
    <g>
      <rect x={x} y={y} width={160} height={92} rx={8} className="fill-card stroke-border" strokeWidth={1.5} />
      <Label x={x + 80} y={y + 22} text={title} className="fill-foreground text-[13px] font-medium" />
      {Array.from({ length: dots }, (_, i) => (
        <circle key={i} cx={x + 80 + (i - (dots - 1) / 2) * 16} cy={y + 42} r={5} style={{ fill: "var(--chart-1)" }} />
      ))}
      {note && <Label x={x + 80} y={y + 66} text={note} />}
      {note2 && <Label x={x + 80} y={y + 81} text={note2} />}
    </g>
  )
}

function GroupingDiagram() {
  return (
    <Diagram title={T.groupTitle} desc={T.groupDesc} width={900} height={250}>
      {(a) => (
        <>
          <rect x={4} y={6} width={662} height={164} rx={12} className="fill-muted stroke-border" strokeWidth={1.5} />
          <Label x={20} y={30} text={T.attackerIp} className="fill-foreground text-[13px] font-semibold" anchor="start" />
          <SessionBox x={20} y={50} title={T.sshLogin} note={T.bySession} note2={T.byLoggedId} dots={2} />
          <Arrow d="M180 96H296" end={a} dashed />
          <Label x={238} y={86} text={T.within} />
          <Label x={238} y={114} text={T.linked} />
          <SessionBox x={298} y={50} title={T.sshShell} note={T.bySession} note2={T.byLoggedId} dots={5} />
          <SessionBox x={490} y={50} title={T.http} note={T.byGap} dots={4} />

          <rect x={700} y={6} width={196} height={164} rx={12} className="fill-muted stroke-border" strokeWidth={1.5} />
          <Label x={716} y={30} text={T.otherIp} className="fill-foreground text-[13px] font-semibold" anchor="start" />
          <SessionBox x={718} y={50} title={T.sshLogin} note={T.bySession} note2={T.byLoggedId} dots={3} />

          {/* No arrowhead: the hint has no direction. */}
          <path d="M100 144V204H798V144" fill="none" className="stroke-muted-foreground" strokeWidth={1.5} strokeDasharray="2 5" strokeLinecap="round" />
          <Label x={449} y={196} text={T.hint} />
          <circle cx={16} cy={236} r={5} style={{ fill: "var(--chart-1)" }} />
          <Label x={28} y={240} text={T.dotIsEvent} anchor="start" />
        </>
      )}
    </Diagram>
  )
}

export const DIAGRAMS: Record<DiagramId, () => React.ReactNode> = {
  flow: FlowDiagram,
  stages: StagesDiagram,
  "stage-choice": StageChoiceDiagram,
  grouping: GroupingDiagram,
}
