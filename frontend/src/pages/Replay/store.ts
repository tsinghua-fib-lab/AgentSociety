import { makeAutoObservable, runInAction } from "mobx";
import { Agent, AgentDialog, AgentProfile, AgentStatus, AgentSurvey, LngLat, Time, ApiMetric } from "./components/type";
import { message } from "antd";
import { createContext, useContext } from "react";
import { t } from "i18next";
import { Experiment, Survey } from "../../components/type";
import { round4 } from "../../components/util";
import { loadData, loadList } from "../../components/fetch";

const formatStatus = (status: unknown): string | number => {
    if (typeof status === 'number') {
        return round4(status)
    } else if (typeof status === 'string') {
        if (status == "") {
            return '-'
        }
        return status
    } else if (status === undefined || status === null) {
        return '-'
    } else if (typeof status === 'object') {
        if (Array.isArray(status)) {
            return JSON.stringify(status.map(s => formatStatus(s)))
        }
        return JSON.stringify(status)
    }
    return String(status)
}

function formatFields(fields: Record<string, unknown>) {
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, formatStatus(value)]))
}

function formatAgentStatus(row: AgentStatus): AgentStatus {
    return typeof row.status === 'object' && row.status !== null
        ? { ...row, status: formatFields(row.status) }
        : row
}

function throughTime<T extends Time>(rows: T[], time?: Time) {
    return time ? rows.filter(row => row.day < time.day || (row.day === time.day && row.t <= time.t)) : []
}

function reportError(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return
    message.error({ key: 'replay-load', content: t('common.loadFailed') })
    console.error('Replay request failed', error)
}

export class ReplayStore {
    mapCenter: LngLat = { lng: 116.39124329043085, lat: 39.906120097057055 }
    private centered = false
    private profiles = new Map<number, AgentProfile>()
    private statuses: AgentStatus[] = []
    private dialogs: AgentDialog[] = []
    private surveys: AgentSurvey[] = []
    private session?: AbortController
    private frame?: AbortController
    private histories = new Map<string, AbortController>()
    private loadedTime?: Time
    private refreshing = false
    private seeking = false

    experiment?: Experiment
    timeline: Time[] = []
    index = 0
    agents = new Map<number, Agent>()
    clickedAgentID?: number
    metrics = new Map<string, ApiMetric[]>()
    id2surveys = new Map<string, Survey>()
    heatmapKeyInStatus?: string

    constructor(readonly expID: string) {
        // 每次替换完整快照，避免 MobX 递归代理每个智能体的静态字段。
        makeAutoObservable(this, {}, { deep: false })
    }

    private get base() {
        return `/api/experiments/${this.expID}`
    }

    setHeatmapKeyInStatus(key?: string) {
        this.heatmapKeyInStatus = key
    }

    dispose() {
        this.session?.abort()
        this.frame?.abort()
        for (const request of this.histories.values()) request.abort()
        this.histories.clear()
        this.loadedTime = undefined
        this.refreshing = false
        this.seeking = false
    }

    async init() {
        this.dispose()
        const { signal } = this.session = new AbortController()
        this.centered = false
        this.experiment = undefined
        this.heatmapKeyInStatus = undefined
        this.timeline = []
        this.index = 0
        this.agents = new Map()
        this.metrics = new Map()
        this.id2surveys = new Map()
        this.setClickedAgentID()
        await Promise.all([
            this.loadTimeline(signal, false),
            this.loadMetrics(signal),
            loadList<Survey>('/api/surveys', signal).then(rows => {
                if (!signal.aborted) runInAction(() => {
                    this.id2surveys = new Map(rows.map(row => [row.id, row]))
                })
            }).catch(error => reportError(error, signal)),
        ])
    }

    private async loadMetrics(signal: AbortSignal) {
        try {
            const metrics = await loadData<Record<string, ApiMetric[]>>(`${this.base}/metrics`, signal)
            if (!signal.aborted) runInAction(() => {
                this.metrics = new Map(Object.entries(metrics ?? {}))
            })
        } catch (error) {
            reportError(error, signal)
        }
    }

    private async loadTimeline(signal: AbortSignal, live: boolean) {
        const previousFrame = this.frame
        try {
            const [experiment, timeline, profiles] = await Promise.all([
                loadData<Experiment>(this.base, signal),
                loadList<Time>(`${this.base}/timeline`, signal),
                live ? undefined : loadList<AgentProfile>(`${this.base}/agents/-/profile`, signal),
            ])
            if (signal.aborted || previousFrame !== this.frame) return
            runInAction(() => {
                this.experiment = experiment
                if (profiles) this.profiles = new Map(profiles.map(row => [row.id, {
                    ...row, profile: formatFields(row.profile ?? {}),
                }]))
                this.timeline = timeline
                this.index = live ? Math.max(0, timeline.length - 1) : 0
            })
            if (timeline.length) await this.seek(this.index)
        } catch (error) {
            reportError(error, signal)
        }
    }

    // 录制完成的实验只按帧请求位置和状态，历史记录与指标不随游标变化。
    async seek(index: number) {
        const time = this.timeline[index]
        if (!time) return
        this.frame?.abort()
        const { signal } = this.frame = new AbortController()
        this.index = index
        this.seeking = true
        try {
            const url = `${this.base}/agents/-/status?day=${time.day}&t=${time.t}`
            const rows = await loadList<AgentStatus>(url, signal)
            if (signal.aborted) return
            const agents = new Map<number, Agent>()
            for (const row of rows) {
                const profile = this.profiles.get(row.id)
                if (profile) agents.set(row.id, { ...profile, ...formatAgentStatus(row) })
            }
            runInAction(() => {
                this.loadedTime = time
                this.agents = agents
                if (!this.centered) {
                    const located = rows.filter(row => Number.isFinite(row.lng) && Number.isFinite(row.lat))
                    if (located.length) {
                        this.mapCenter = {
                            lng: located.reduce((sum, row) => sum + row.lng, 0) / located.length,
                            lat: located.reduce((sum, row) => sum + row.lat, 0) / located.length,
                        }
                        this.centered = true
                    }
                }
            })
        } catch (error) {
            if (!signal.aborted) runInAction(() => {
                this.loadedTime = undefined
                this.agents = new Map()
            })
            reportError(error, signal)
        } finally {
            if (!signal.aborted) runInAction(() => { this.seeking = false })
        }
    }

    get busy() {
        return this.seeking || this.refreshing
    }

    async refresh() {
        const signal = this.session?.signal
        if (!signal || signal.aborted || this.refreshing || this.experiment?.status !== 1) return
        this.refreshing = true
        try {
            await Promise.all([this.loadTimeline(signal, true), this.loadMetrics(signal), this.loadSelection()])
        } finally {
            if (!signal.aborted) runInAction(() => { this.refreshing = false })
        }
    }

    setClickedAgentID(agentID?: number) {
        this.clickedAgentID = agentID
        this.statuses = []
        this.dialogs = []
        this.surveys = []
        return this.loadSelection()
    }

    private loadSelection() {
        return Promise.all([
            this.loadHistory<AgentStatus>('status', rows => { this.statuses = rows.map(formatAgentStatus) }),
            this.refreshHistory(this.clickedAgentID, 'dialog'),
            this.refreshHistory(this.clickedAgentID, 'survey'),
        ])
    }

    refreshHistory(agentID: number | undefined, kind: 'dialog' | 'survey') {
        if (agentID !== this.clickedAgentID) return
        return kind === 'dialog'
            ? this.loadHistory<AgentDialog>(kind, rows => { this.dialogs = rows })
            : this.loadHistory<AgentSurvey>(kind, rows => { this.surveys = rows })
    }

    private async loadHistory<T>(kind: string, apply: (rows: T[]) => void) {
        this.histories.get(kind)?.abort()
        if (this.clickedAgentID === undefined || this.session?.signal.aborted) return
        const request = new AbortController()
        this.histories.set(kind, request)
        try {
            const rows = await loadList<T>(`${this.base}/agents/${this.clickedAgentID}/${kind}`, request.signal)
            if (!request.signal.aborted) runInAction(() => apply(rows))
        } catch (error) {
            reportError(error, request.signal)
        }
    }

    get interactionTime() {
        return !this.busy && this.experiment?.status === 1 && this.clickedAgent ? this.loadedTime : undefined
    }

    get clickedAgent() {
        return this.clickedAgentID === undefined ? undefined : this.agents.get(this.clickedAgentID)
    }

    get clickedAgentStatuses() {
        return throughTime(this.statuses, this.loadedTime)
    }

    get clickedAgentDialogs() {
        return throughTime(this.dialogs, this.loadedTime)
    }

    get clickedAgentSurveys() {
        return throughTime(this.surveys, this.loadedTime)
    }
}

export const StoreContext = createContext<ReplayStore | null>(null)

export function useReplayStore() {
    const store = useContext(StoreContext)
    if (!store) throw new Error('Missing replay store')
    return store
}
