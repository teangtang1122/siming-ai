import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isCancel } from 'axios'
import {
  Alert,
  Button,
  Collapse,
  Dropdown,
  Empty,
  Form,
  Input,
  List,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  AuditOutlined,
  BookOutlined,
  DeleteOutlined,
  DiffOutlined,
  FileTextOutlined,
  HistoryOutlined,
  HighlightOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  PlusOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { apiClient } from '../../api/client'
import { SaveStatusIndicator } from '../../components/interaction'
import { useAiPanelContext } from '../../contexts/AiPanelContext'
import { useModelOptions } from '../../hooks/useModelOptions'
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard'
import { formatApiDateTime } from '../../utils/dateTime'
import {
  WriterReviewDialogs,
  type DeAiPreview,
  type DeAiTarget,
  type QualityScorePreview,
  type QualityScoreTarget,
} from './WriterReviewDialogs'
import { useWriterSourceNavigation } from './useWriterSourceNavigation'
import { WriterSaveActions, WriterSaveGuidance, type ChapterSaveMode } from './WriterSaveActions'
import { QuickReferenceDrawer } from './QuickReferenceDrawer'
import { buildTextDiff } from './textDiff'

const DIFF_TYPE_LABEL: Record<string, string> = {
  insert: '新增',
  delete: '删除',
  replace: '修改',
}

const { Paragraph, Text, Title } = Typography
const { TextArea } = Input

interface ApiResponse<T> {
  code: number
  message: string
  data: T
}

interface ChapterItem {
  id: string
  project_id: string
  outline_node_id?: string | null
  title: string
  word_count: number
  current_version: number
  cataloging_required: boolean
  sort_order: number
  outline_title?: string | null
  outline_status?: string | null
  outline_node_type?: string | null
  outline_path: string[]
  summary_text?: string | null
  key_events?: string[]
  created_at: string
  updated_at: string
}

interface ChapterDetail extends ChapterItem {
  content: string
  snapshot_count: number
  cataloging_job?: {
    started?: boolean
    job_id?: string
    operation_id?: string | null
    status?: string
    error?: string
  }
}

interface WriterCatalogingJob {
  id: string
  status: string
  current_chapter_id?: string | null
  blocked_chapter_id?: string | null
  last_completed_chapter_id?: string | null
  error?: string | null
}

interface SnapshotItem {
  id: string
  chapter_id: string
  version_number: number
  word_count: number
  trigger_type: string
  created_at: string
}

interface OutlineNode {
  id: string
  parent_id?: string | null
  node_type: 'volume' | 'chapter' | 'section'
  title: string
  status: string
  sort_order: number
  children: OutlineNode[]
}

interface DiffChange {
  type: 'equal' | 'replace' | 'delete' | 'insert'
  from_start: number
  from_end: number
  to_start: number
  to_end: number
  from_lines: string[]
  to_lines: string[]
}

interface DiffResponse {
  from_snapshot: SnapshotItem
  to_snapshot: SnapshotItem
  changes: DiffChange[]
  total_changes: number
}

interface ChapterFormValues {
  title: string
  outline_node_id?: string
  content: string
}

interface PendingChapterDraft {
  draft_id: string
  project_id: string
  title: string
  outline_node_id?: string | null
  context_manifest_id?: string | null
  saved_chapter_id?: string | null
  draft_kind?: 'new' | 'revision'
  target_chapter_id?: string | null
  base_chapter_version?: number | null
  draft_status: 'pending' | 'saved' | 'discarded' | 'superseded'
  content: string
  word_count: number
}

interface AppliedDeAiRevision {
  before: string
  after: string
}

interface AppliedGeneratedRevision {
  draftId: string
  draftVersion: string
  before: ChapterFormValues
  wasDirty: boolean
}

interface WriterPageProps {
  projectId: string
  focusChapterId?: string
  sourceLocatorKey?: string
}

const STATUS_COLOR: Record<string, string> = {
  pending: 'default',
  in_progress: 'processing',
  completed: 'success',
}

const STATUS_LABEL: Record<string, string> = {
  pending: '待规划',
  in_progress: '进行中',
  completed: '已完成',
}

export function chapterStatusLabel(status?: string | null) {
  if (!status) return ''
  return STATUS_LABEL[status] || '未知状态'
}

const TRIGGER_LABEL: Record<string, string> = {
  manual_save: '手动保存',
  ai_insert: 'AI 插入',
  ai_revision: 'AI 修订',
  de_ai: '去除 AI 味',
  restore: '版本恢复',
}

function flattenOutline(nodes: OutlineNode[], depth = 0, prefix: string[] = []): Array<{
  id: string
  title: string
  node_type: OutlineNode['node_type']
  depth: number
  path: string[]
}> {
  return nodes.flatMap((node) => {
    const path = [...prefix, node.title]
    return [
      { id: node.id, title: node.title, node_type: node.node_type, depth, path },
      ...flattenOutline(node.children || [], depth + 1, path),
    ]
  })
}

function WriterPage({ projectId, focusChapterId, sourceLocatorKey }: WriterPageProps) {
  const [form] = Form.useForm<ChapterFormValues>()
  const [chapters, setChapters] = useState<ChapterItem[]>([])
  const [draggedChapterId, setDraggedChapterId] = useState<string | null>(null)
  const [dragOverChapterId, setDragOverChapterId] = useState<string | null>(null)
  const [reordering, setReordering] = useState(false)
  const [outlineOptions, setOutlineOptions] = useState<Array<{ value: string; label: string; disabled?: boolean }>>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const {
    isDirty,
    getEditRevision,
    hasUnsavedChanges,
    saveStatus,
    saveError,
    markDirty,
    markSaved,
    markSaving,
    markSaveFailed,
    confirmLeave,
  } = useUnsavedGuard()
  const [detail, setDetail] = useState<ChapterDetail | null>(null)
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([])
  const [creating, setCreating] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveMode, setSaveMode] = useState<ChapterSaveMode | null>(null)
  const saveInFlightRef = useRef(false)
  const [discardingDraft, setDiscardingDraft] = useState(false)
  const [catalogingStartedChapterId, setCatalogingStartedChapterId] = useState<string | null>(null)
  const [catalogingError, setCatalogingError] = useState<string | null>(null)
  const [diffLoading, setDiffLoading] = useState(false)
  const [fromSnapshotId, setFromSnapshotId] = useState<string | undefined>()
  const [toSnapshotId, setToSnapshotId] = useState<string | undefined>()
  const [diff, setDiff] = useState<DiffResponse | null>(null)
  const [deAiOpen, setDeAiOpen] = useState(false)
  const [deAiLoading, setDeAiLoading] = useState(false)
  const [deAiModel, setDeAiModel] = useState<string>()
  const [deAiTarget, setDeAiTarget] = useState<DeAiTarget | null>(null)
  const [deAiPreview, setDeAiPreview] = useState<DeAiPreview | null>(null)
  const [appliedDeAiRevision, setAppliedDeAiRevision] = useState<AppliedDeAiRevision | null>(null)
  const [appliedGeneratedRevision, setAppliedGeneratedRevision] = useState<AppliedGeneratedRevision | null>(null)
  const [revisionCompareOpen, setRevisionCompareOpen] = useState(false)
  const [quickRefOpen, setQuickRefOpen] = useState(false)
  const [qualityOpen, setQualityOpen] = useState(false)
  const [qualityLoading, setQualityLoading] = useState(false)
  const [qualityModel, setQualityModel] = useState<string>()
  const [qualityTarget, setQualityTarget] = useState<QualityScoreTarget | null>(null)
  const [qualityPreview, setQualityPreview] = useState<QualityScorePreview | null>(null)

  const {
    setAiContext,
    refreshKey,
    generatedDraft,
    openGeneratedDraft,
    updateGeneratedDraft,
  } = useAiPanelContext()
  const pendingGeneratedDraft = generatedDraft?.projectId === projectId && generatedDraft.status === 'pending'
    ? generatedDraft
    : null
  const pendingRevisionDraft = pendingGeneratedDraft?.draftKind === 'revision'
    ? pendingGeneratedDraft
    : null
  const pendingNewDraft = pendingGeneratedDraft && pendingGeneratedDraft.draftKind !== 'revision'
    ? pendingGeneratedDraft
    : null
  const pendingGeneratedDraftVersion = pendingGeneratedDraft
    ? `${pendingGeneratedDraft.draftId}:${pendingGeneratedDraft.contextManifestId || 'unversioned'}`
    : null
  const revisionTargetLoaded = Boolean(
    pendingRevisionDraft?.targetChapterId
    && detail?.id === pendingRevisionDraft.targetChapterId,
  )
  const revisionVersionMatches = Boolean(
    revisionTargetLoaded
    && pendingRevisionDraft?.baseChapterVersion
    && detail?.current_version === pendingRevisionDraft.baseChapterVersion,
  )
  const activeEditorDraft = pendingNewDraft
    || (appliedGeneratedRevision?.draftVersion === pendingGeneratedDraftVersion
      ? pendingRevisionDraft
      : null)
  const evaluationModels = useModelOptions('evaluation')
  const writingModels = useModelOptions('writing')
  const modelOptions = evaluationModels.modelOptions
  const modelsLoading = evaluationModels.loading || writingModels.loading

  const editorSelectionRef = useRef<{ start: number; end: number } | null>(null)
  const [selectedText, setSelectedText] = useState('')
  const [selectedTextChapterId, setSelectedTextChapterId] = useState<string | null>(null)
  const watchedOutlineNodeId = Form.useWatch('outline_node_id', form)
  const watchedTitle = Form.useWatch('title', form)
  const watchedContent = Form.useWatch('content', form)
  const chapterIds = useMemo(() => chapters.map((chapter) => chapter.id), [chapters])
  const loadedDraftVersionRef = useRef<string | null>(null)
  const closedDraftIdRef = useRef<string | null>(null)
  const [chapterSearch, setChapterSearch] = useState('')
  const [chapterListCollapsed, setChapterListCollapsed] = useState(false)
  const detailRequestVersionRef = useRef(0)
  const snapshotRequestVersionRef = useRef(0)
  const pendingNewDraftRef = useRef(pendingNewDraft)
  pendingNewDraftRef.current = pendingNewDraft
  const editorOwnerRef = useRef('')
  editorOwnerRef.current = `${projectId}:${selectedId}:${creating}:${pendingNewDraft?.draftId || ''}`
  const loadedChapterRef = useRef<string | null>(null)


  const getContentTextArea = () => document.querySelector<HTMLTextAreaElement>(
    'textarea.writer-content-input, .writer-content-input textarea',
  )

  const getSelectedText = (): string => {
    const el = getContentTextArea()
    if (!el) return ''
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? 0
    editorSelectionRef.current = { start, end }
    return el.value.substring(start, end)
  }

  const captureEditorSelection = () => {
    const el = getContentTextArea()
    if (!el) return
    editorSelectionRef.current = {
      start: el.selectionStart ?? 0,
      end: el.selectionEnd ?? 0,
    }
    const selected = getSelectedText()
    setSelectedText(selected)
    setSelectedTextChapterId(selectedId)
  }


  const fetchChapters = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiClient.get<ApiResponse<{ items: ChapterItem[]; total: number }>>(`/projects/${projectId}/chapters`)
      setChapters(res.data.data.items)
      if (!selectedId && !creating && res.data.data.items.length > 0) {
        setSelectedId(res.data.data.items[0].id)
      }
      if (selectedId && !res.data.data.items.some((item) => item.id === selectedId)) {
        setSelectedId(res.data.data.items[0]?.id || null)
      }
    } catch (err: any) {
      message.error(err.message || '获取章节列表失败')
    } finally {
      setLoading(false)
    }
  }, [creating, projectId, selectedId])

  const fetchOutline = useCallback(async () => {
    try {
      const res = await apiClient.get<ApiResponse<{ items: OutlineNode[]; flat: OutlineNode[]; total: number }>>(`/projects/${projectId}/outline`)
      const flattened = flattenOutline(res.data.data.items)
      setOutlineOptions(flattened.map((item) => ({
        value: item.id,
        label: `${'　'.repeat(item.depth)}${item.path.join(' / ')}${item.node_type === 'volume' ? '（卷）' : item.node_type === 'section' ? '（小节）' : ''}`,
        disabled: item.node_type !== 'chapter',
      })))
    } catch (err: any) {
      message.error(err.message || '获取大纲失败')
    }
  }, [projectId])

  const fetchSnapshots = useCallback(async (chapterId: string) => {
    const requestVersion = ++snapshotRequestVersionRef.current
    try {
      const res = await apiClient.get<ApiResponse<{ items: SnapshotItem[]; total: number }>>(`/projects/${projectId}/chapters/${chapterId}/snapshots`)
      if (requestVersion !== snapshotRequestVersionRef.current || pendingNewDraftRef.current) return
      const items = res.data.data.items
      setSnapshots(items)
      setDiff(null)
      setFromSnapshotId(items[1]?.id || items[0]?.id)
      setToSnapshotId(items[0]?.id)
    } catch {
      if (requestVersion !== snapshotRequestVersionRef.current || pendingNewDraftRef.current) return
      message.warning('获取版本历史失败')
    }
  }, [projectId])

  const fetchDetail = useCallback(async (chapterId: string) => {
    const requestVersion = ++detailRequestVersionRef.current
    const owner = editorOwnerRef.current
    const revision = getEditRevision()
    try {
      const res = await apiClient.get<ApiResponse<ChapterDetail>>(`/projects/${projectId}/chapters/${chapterId}`)
      if (requestVersion !== detailRequestVersionRef.current || pendingNewDraftRef.current) return
      if (owner !== editorOwnerRef.current || revision !== getEditRevision()) return
      if (loadedChapterRef.current === `${projectId}:${chapterId}` && hasUnsavedChanges()) {
        setDetail(current => current?.id === chapterId && current.current_version === res.data.data.current_version
          ? { ...current, cataloging_required: res.data.data.cataloging_required,
              summary_text: res.data.data.summary_text, key_events: res.data.data.key_events }
          : current)
        return
      }
      loadedChapterRef.current = `${projectId}:${chapterId}`
      setDetail(res.data.data)
      if (!res.data.data.cataloging_required) setCatalogingStartedChapterId(null)
      setCreating(false)
      form.setFieldsValue({
        title: res.data.data.title,
        outline_node_id: res.data.data.outline_node_id || undefined,
        content: res.data.data.content,
      })
      setAppliedDeAiRevision(null)
      setAppliedGeneratedRevision(null)
      markSaved()
      fetchSnapshots(chapterId)
    } catch (err: any) {
      if (requestVersion !== detailRequestVersionRef.current || pendingNewDraftRef.current) return
      message.error(err.message || '获取章节详情失败')
    }
  }, [fetchSnapshots, form, getEditRevision, hasUnsavedChanges, markSaved, projectId])

  const blockFormalChapterNavigation = useCallback(() => {
    if (saveInFlightRef.current) return true
    if (!pendingNewDraftRef.current) return false
    message.info('请先保存或丢弃当前 AI 章节草稿；处理前草稿是正文编辑器的唯一内容')
    return true
  }, [])

  const focusSourceChapter = useCallback((chapterId: string) => {
    if (blockFormalChapterNavigation()) return
    setCreating(false)
    setSelectedId(chapterId)
  }, [blockFormalChapterNavigation])

  const selectSourceEvidence = useCallback((
    range: { start: number; end: number },
    text: string,
    chapterId: string,
  ) => {
    editorSelectionRef.current = range
    setSelectedText(text)
    setSelectedTextChapterId(chapterId)
  }, [])

  useWriterSourceNavigation({
    projectId,
    focusChapterId,
    sourceLocatorKey,
    chapterIds,
    detail,
    confirmLeave,
    onFocusChapter: focusSourceChapter,
    onEvidenceSelected: selectSourceEvidence,
  })

  useEffect(() => {
    fetchOutline()
    fetchChapters()
  }, [fetchChapters, fetchOutline])

  useEffect(() => {
    setCatalogingError(null)
    if (!selectedId || pendingNewDraft || !detail?.cataloging_required) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refreshCataloging = async () => {
      try {
        const [response, chapterResponse] = await Promise.all([
          apiClient.get<ApiResponse<{ items: WriterCatalogingJob[] }>>(`/projects/${projectId}/cataloging/jobs`),
          apiClient.get<ApiResponse<ChapterDetail>>(`/projects/${projectId}/chapters/${selectedId}`),
        ])
        if (!active) return
        const saved = chapterResponse.data.data
        // The chapter is authoritative even when a completed job no longer
        // points at this chapter (for example, a multi-chapter job moved on).
        if (saved.id === selectedId && saved.current_version === detail.current_version
          && !saved.cataloging_required) {
          setDetail((current) => current?.id === saved.id && current.current_version === saved.current_version
            ? { ...current, cataloging_required: false, summary_text: saved.summary_text, key_events: saved.key_events }
            : current)
          setCatalogingStartedChapterId(null)
          setCatalogingError(null)
          void fetchChapters()
          return
        }
        const job = response.data.data.items.find((item) => (
          item.current_chapter_id === selectedId
          || item.blocked_chapter_id === selectedId
          || item.last_completed_chapter_id === selectedId
        ))
        if (job) {
          const running = ['pending', 'queued', 'running'].includes(job.status)
          setCatalogingStartedChapterId(running ? selectedId : null)
          if (running) setCatalogingError(null)
          else if (job.error) setCatalogingError(job.error)
        }
      } catch {
        // A transient status-read failure is not evidence that the job stopped.
      }
      if (active) timer = setTimeout(refreshCataloging, 5000)
    }
    void refreshCataloging()
    return () => { active = false; if (timer) clearTimeout(timer) }
  }, [detail?.cataloging_required, detail?.current_version, fetchChapters, pendingNewDraft, projectId, selectedId])

  useEffect(() => {
    if (generatedDraft?.projectId === projectId) return
    let active = true
    apiClient.get<ApiResponse<PendingChapterDraft | null>>(
      `/projects/${projectId}/chapter-drafts/pending`,
    ).then((response) => {
      const draft = response.data.data
      if (!active || !draft) return
      openGeneratedDraft({
        draftId: draft.draft_id,
        projectId: draft.project_id,
        title: draft.title,
        outlineNodeId: draft.outline_node_id || null,
        contextManifestId: draft.context_manifest_id || null,
        savedChapterId: draft.saved_chapter_id || null,
        draftKind: draft.draft_kind === 'revision' ? 'revision' : 'new',
        targetChapterId: draft.target_chapter_id || null,
        baseChapterVersion: draft.base_chapter_version ?? null,
        content: draft.content,
        wordCount: draft.word_count,
        status: draft.draft_status,
      })
    }).catch(() => {
      // A missing restore request must not prevent normal chapter editing.
    })
    return () => { active = false }
  }, [generatedDraft?.projectId, openGeneratedDraft, projectId])

  useEffect(() => {
    // A generated new-chapter draft owns the editor until the author saves it.  Do not
    // start (or re-start) a detail fetch for the previously selected chapter:
    // that response can arrive after the draft and overwrite its form values.
    if (pendingNewDraft) return
    if (selectedId) {
      fetchDetail(selectedId)

    } else if (!creating) {
      setDetail(null)
      setSnapshots([])

      form.resetFields()
    }
  }, [creating, fetchDetail, form, pendingNewDraft, selectedId])

  useEffect(() => {
    if (!pendingGeneratedDraft) return
    if (loadedDraftVersionRef.current === pendingGeneratedDraftVersion) return
    loadedDraftVersionRef.current = pendingGeneratedDraftVersion
    if (pendingRevisionDraft) {
      setCreating(false)
      if (pendingRevisionDraft.targetChapterId && selectedId !== pendingRevisionDraft.targetChapterId) {
        if (isDirty) {
          message.warning('修订候选已保留；当前编辑尚未保存，请保存或放弃后再打开目标章节')
          return
        }
        setSelectedId(pendingRevisionDraft.targetChapterId)
      }
      if (appliedGeneratedRevision?.draftId === pendingRevisionDraft.draftId) {
        form.setFieldsValue({
          title: pendingRevisionDraft.title,
          outline_node_id: pendingRevisionDraft.outlineNodeId || undefined,
          content: pendingRevisionDraft.content,
        })
        setAppliedGeneratedRevision((current) => current ? {
          ...current,
          draftVersion: pendingGeneratedDraftVersion || current.draftVersion,
        } : current)
        markDirty()
      }
      return
    }
    detailRequestVersionRef.current += 1
    snapshotRequestVersionRef.current += 1
    setSelectedId(null)
    setCreating(true)
    setDetail(null)
    setSnapshots([])
    setDiff(null)
    setAppliedDeAiRevision(null)
    setAppliedGeneratedRevision(null)
    setCatalogingStartedChapterId(null)
    editorSelectionRef.current = null
    setSelectedText('')
    setSelectedTextChapterId(null)
    form.setFieldsValue({
      title: pendingGeneratedDraft.title,
      outline_node_id: pendingGeneratedDraft.outlineNodeId || undefined,
      content: pendingGeneratedDraft.content,
    })
    markDirty()
  }, [
    appliedGeneratedRevision?.draftId,
    form,
    isDirty,
    markDirty,
    pendingGeneratedDraft,
    pendingGeneratedDraftVersion,
    pendingRevisionDraft,
    selectedId,
  ])

  useEffect(() => {
    if (
      generatedDraft?.projectId !== projectId
      || generatedDraft.status !== 'saved'
      || !generatedDraft.savedChapterId
    ) return
    setCreating(false)
    setSelectedId(generatedDraft.savedChapterId)
  }, [generatedDraft?.projectId, generatedDraft?.savedChapterId, generatedDraft?.status, projectId])

  useEffect(() => {
    if (
      generatedDraft?.projectId !== projectId
      || generatedDraft.status !== 'discarded'
    ) return
    if (closedDraftIdRef.current === generatedDraft.draftId) {
      if (
        generatedDraft.draftKind !== 'revision'
        && !selectedId
        && chapters[0]?.id
      ) setSelectedId(chapters[0].id)
      return
    }
    closedDraftIdRef.current = generatedDraft.draftId
    loadedDraftVersionRef.current = null
    pendingNewDraftRef.current = null
    setRevisionCompareOpen(false)

    if (generatedDraft.draftKind === 'revision') {
      if (appliedGeneratedRevision?.draftId === generatedDraft.draftId) {
        form.setFieldsValue(appliedGeneratedRevision.before)
        if (appliedGeneratedRevision.wasDirty) markDirty()
        else markSaved()
      }
      setAppliedGeneratedRevision(null)
      return
    }

    detailRequestVersionRef.current += 1
    snapshotRequestVersionRef.current += 1
    setAppliedDeAiRevision(null)
    setAppliedGeneratedRevision(null)
    setCatalogingStartedChapterId(null)
    editorSelectionRef.current = null
    setSelectedText('')
    setSelectedTextChapterId(null)
    markSaved()

    setCreating(false)
    const nextChapterId = chapters[0]?.id || null
    setSelectedId(nextChapterId)
    if (!nextChapterId) {
      setDetail(null)
      setSnapshots([])
      setDiff(null)
      form.resetFields()
    }
  }, [
    appliedGeneratedRevision,
    chapters,
    form,
    generatedDraft,
    markDirty,
    markSaved,
    projectId,
    selectedId,
  ])

  // Sync selections to AI context
  useEffect(() => {
    setAiContext({
      selectedText,
      selectedTextChapterId,
    })
  }, [selectedText, selectedTextChapterId, setAiContext])

  useEffect(() => {
    if (!pendingGeneratedDraft?.draftId) return
    if (
      pendingRevisionDraft?.draftId
      && appliedGeneratedRevision?.draftVersion !== pendingGeneratedDraftVersion
    ) return
    const editorValues = form.getFieldsValue(true) as Partial<ChapterFormValues>
    const nextTitle = String(editorValues.title || '')
    const nextOutlineNodeId = editorValues.outline_node_id || null
    const nextContent = String(editorValues.content || '')
    if (
      pendingGeneratedDraft.title === nextTitle
      && pendingGeneratedDraft.outlineNodeId === nextOutlineNodeId
      && pendingGeneratedDraft.content === nextContent
    ) return
    updateGeneratedDraft({
      title: nextTitle,
      outlineNodeId: nextOutlineNodeId,
      content: nextContent,
    })
  }, [
    appliedGeneratedRevision?.draftVersion,
    form,
    pendingGeneratedDraft?.content,
    pendingGeneratedDraft?.draftId,
    pendingGeneratedDraft?.outlineNodeId,
    pendingGeneratedDraft?.title,
    pendingGeneratedDraftVersion,
    pendingRevisionDraft?.draftId,
    updateGeneratedDraft,
    watchedContent,
    watchedOutlineNodeId,
    watchedTitle,
  ])

  // Refresh data when AI applies changes
  useEffect(() => {
    if (refreshKey > 0) {
      fetchChapters()
      fetchOutline()
      if (selectedId && !pendingNewDraft) fetchDetail(selectedId)
    }
  }, [fetchChapters, fetchDetail, fetchOutline, pendingNewDraft, refreshKey, selectedId])

  const startCreate = () => {
    if (blockFormalChapterNavigation()) return
    confirmLeave(() => {
      setCreating(true)
      setSelectedId(null)
      setDetail(null)
      setSnapshots([])
      setDiff(null)
      setAppliedDeAiRevision(null)
      form.setFieldsValue({ title: '', outline_node_id: undefined, content: '' })
      markSaved()
    })
  }

  const selectChapter = (chapterId: string) => {
    if (blockFormalChapterNavigation()) return
    confirmLeave(() => setSelectedId(chapterId))
  }

  const openRevisionTarget = () => {
    if (saveInFlightRef.current || !pendingRevisionDraft?.targetChapterId) return
    confirmLeave(() => {
      setCreating(false)
      setSelectedId(pendingRevisionDraft.targetChapterId)
    })
  }

  const applyGeneratedRevisionNow = () => {
    if (saveInFlightRef.current) return
    if (
      !pendingRevisionDraft
      || !pendingGeneratedDraftVersion
      || !revisionTargetLoaded
      || !revisionVersionMatches
    ) {
      message.error('目标章节版本已变化，候选稿保持独立；请重新生成或人工合并差异')
      return
    }
    const before = form.getFieldsValue(true) as ChapterFormValues
    setAppliedGeneratedRevision({
      draftId: pendingRevisionDraft.draftId,
      draftVersion: pendingGeneratedDraftVersion,
      before,
      wasDirty: isDirty,
    })
    form.setFieldsValue({
      title: pendingRevisionDraft.title,
      outline_node_id: pendingRevisionDraft.outlineNodeId || undefined,
      content: pendingRevisionDraft.content,
    })
    setAppliedDeAiRevision(null)
    markDirty()
    message.info('修订候选已应用到编辑器，尚未保存')
  }

  const applyGeneratedRevision = () => {
    if (!isDirty || appliedGeneratedRevision?.draftVersion === pendingGeneratedDraftVersion) {
      applyGeneratedRevisionNow()
      return
    }
    Modal.confirm({
      title: '用修订候选替换当前未保存编辑？',
      content: '当前手动修改会暂时被候选稿替换；应用后仍可点击“撤销应用”恢复。',
      okText: '应用候选',
      cancelText: '保留当前编辑',
      onOk: applyGeneratedRevisionNow,
    })
  }

  const undoGeneratedRevision = () => {
    if (saveInFlightRef.current || !appliedGeneratedRevision) return
    form.setFieldsValue(appliedGeneratedRevision.before)
    if (appliedGeneratedRevision.wasDirty) markDirty()
    else markSaved()
    setAppliedGeneratedRevision(null)
  }

  const confirmDeleteChapter = () => {
    const chapterTitle = detail?.title
      || chapters.find((chapter) => chapter.id === selectedId)?.title
      || '当前章节'
    Modal.confirm({
      title: `删除「${chapterTitle}」？`,
      content: '该章节的正文、版本历史和出场记录将一并移至回收站，7 天内可恢复。',
      okText: '删除',
      cancelText: '取消',
      okButtonProps: { danger: true },
      onOk: deleteChapter,
    })
  }

  const discardGeneratedChapterDraft = async () => {
    const draft = pendingGeneratedDraft
    if (!draft || discardingDraft) return
    setDiscardingDraft(true)
    try {
      await apiClient.delete(`/projects/${projectId}/chapter-drafts/${draft.draftId}`)
      updateGeneratedDraft({ status: 'discarded' })
      fetchChapters()
      message.success('章节草稿已移至回收站，7 天内可恢复；正式正文未改变')
    } catch (err: any) {
      message.error(err?.response?.data?.detail || err.message || '丢弃章节草稿失败')
    } finally {
      setDiscardingDraft(false)
    }
  }

  const confirmDiscardGeneratedChapterDraft = () => {
    if (!pendingGeneratedDraft) return
    Modal.confirm({
      title: '丢弃这份 AI 章节草稿？',
      content: pendingGeneratedDraft.draftKind === 'revision'
        ? '修订候选将移至回收站，7 天内可恢复；如已应用，将恢复应用前的编辑内容。未保存的手动修改不会保留。'
        : '已生成草稿将移至回收站，7 天内可恢复；未保存的手动修改不会保留。已有正式章节和大纲不会改变。',
      okText: '丢弃草稿',
      cancelText: '继续编辑',
      okButtonProps: { danger: true },
      autoFocusButton: 'cancel',
      onOk: discardGeneratedChapterDraft,
    })
  }

  const saveChapter = async (
    values: ChapterFormValues,
    catalogingMode: ChapterSaveMode = 'save_only',
  ) => {
    if (saveInFlightRef.current || (selectedId && catalogingStartedChapterId === selectedId)) return
    if (!values.title.trim()) { message.warning('请输入章节标题'); return }
    if (!pendingNewDraft && !creating && selectedId && detail?.id !== selectedId) {
      message.error('章节仍在加载，请稍后保存')
      return
    }
    const submittedRevision = getEditRevision()
    const savingOwner = editorOwnerRef.current
    saveInFlightRef.current = true
    setSaveMode(catalogingMode)
    setSaving(true)
    markSaving()
    const acceptedRevision = pendingRevisionDraft
      && appliedGeneratedRevision?.draftVersion === pendingGeneratedDraftVersion
      ? pendingRevisionDraft
      : null
    const savingDraft = pendingNewDraft || acceptedRevision
    try {
      const payload = {
        title: values.title.trim(),
        outline_node_id: values.outline_node_id || null,
        content: values.content || '',
        draft_id: savingDraft?.draftId,
        context_manifest_id: savingDraft?.contextManifestId,
        cataloging_mode: catalogingMode,
      }
      let savedChapterId = selectedId
      let savedData: ChapterDetail
      if (pendingNewDraft || creating || !selectedId) {
        const res = await apiClient.post<ApiResponse<ChapterDetail>>(`/projects/${projectId}/chapters`, payload)
        if (savingOwner !== editorOwnerRef.current) return
        savedData = res.data.data
        savedChapterId = res.data.data.id
        loadedChapterRef.current = `${projectId}:${savedChapterId}`
        setSelectedId(savedChapterId)
        setCreating(false)
        setDetail(res.data.data)
      } else {
        const res = await apiClient.put<ApiResponse<ChapterDetail>>(`/projects/${projectId}/chapters/${selectedId}`, {
          ...payload,
          trigger_type: acceptedRevision ? 'ai_revision' : appliedDeAiRevision ? 'de_ai' : 'manual_save',
          expected_version: acceptedRevision?.baseChapterVersion || detail?.current_version,
        })
        if (savingOwner !== editorOwnerRef.current) return
        savedData = res.data.data
        setDetail(res.data.data)
        fetchSnapshots(selectedId)
      }
      if (savingDraft && savedChapterId) {
        updateGeneratedDraft({ status: 'saved', savedChapterId })
      }
      setAppliedDeAiRevision(null)
      setAppliedGeneratedRevision(null)
      if (submittedRevision === getEditRevision()) markSaved()
      else markDirty()
      fetchChapters()
      if (catalogingMode === 'save_and_catalog') {
        setCatalogingError(null)
        if (savedData.cataloging_job?.started) {
          setCatalogingStartedChapterId(savedChapterId)
          message.success('章节已保存，建档已经开始')
        } else {
          setCatalogingStartedChapterId(null)
          const error = savedData.cataloging_job?.error || '建档启动失败'
          setCatalogingError(error)
          message.error('正文已保存，建档未启动；可以稍后重试')
        }
      } else {
        setCatalogingStartedChapterId(null)
        message.success('正文已保存，可以继续修改；满意后再开始建档')
      }
    } catch (err: any) {
      if (isCancel(err)) {
        markDirty()
        return
      }
      const detail = err?.response?.data?.detail || err.message || '保存章节失败'
      markSaveFailed(detail)
      message.error(detail)
      if (savingDraft) {
        try {
          const pending = await apiClient.get<ApiResponse<PendingChapterDraft | null>>(
            `/projects/${projectId}/chapter-drafts/pending`,
          )
          if (pending.data.data?.draft_id !== savingDraft.draftId) {
            updateGeneratedDraft({ status: 'superseded' })
            fetchChapters()
          }
        } catch {
          // Keep the editor draft when the authoritative state cannot be checked.
        }
      }
    } finally {
      saveInFlightRef.current = false
      setSaving(false)
      setSaveMode(null)
    }
  }

  const startCurrentCataloging = async () => {
    if (!selectedId || saveInFlightRef.current) return
    saveInFlightRef.current = true
    setSaving(true)
    setSaveMode('save_and_catalog')
    setCatalogingError(null)
    try {
      const res = await apiClient.post<ApiResponse<ChapterDetail>>(
        `/projects/${projectId}/chapters/${selectedId}/cataloging`,
        {},
      )
      setDetail(res.data.data)
      if (res.data.data.cataloging_job?.started) {
        setCatalogingStartedChapterId(selectedId)
        message.success('建档已经开始；可在聊天或任务中心查看进度')
      } else {
        throw new Error(res.data.data.cataloging_job?.error || '建档启动失败')
      }
    } catch (err: any) {
      setCatalogingStartedChapterId(null)
      const error = err?.response?.data?.detail || err.message || '建档启动失败'
      setCatalogingError(error)
      message.error(error)
    } finally {
      saveInFlightRef.current = false
      setSaving(false)
      setSaveMode(null)
    }
  }

  const submitChapterSave = async (mode: ChapterSaveMode) => {
    if (saveInFlightRef.current || discardingDraft || (selectedId && catalogingStartedChapterId === selectedId)) return
    if (
      mode === 'save_and_catalog'
      && selectedId
      && !creating
      && !isDirty
      && detail?.cataloging_required
    ) {
      await startCurrentCataloging()
      return
    }
    try {
      const values = await form.validateFields()
      await saveChapter(values, mode)
    } catch {
      // Ant Design already renders field validation errors.
    }
  }

  const deleteChapter = async () => {
    if (!selectedId) return
    const chapterId = selectedId
    const owner = editorOwnerRef.current
    try {
      await apiClient.delete(`/projects/${projectId}/chapters/${chapterId}`)
      message.success('章节已移至回收站，7 天内可恢复')
      setChapters((current) => current.filter((chapter) => chapter.id !== chapterId))
      if (owner === editorOwnerRef.current) {
        // The deleted editor no longer owns unsaved work or pending read results.
        detailRequestVersionRef.current += 1
        snapshotRequestVersionRef.current += 1
        loadedChapterRef.current = null
        setSelectedId(null)
        setDetail(null)
        setSnapshots([])
        setDiff(null)
        setAppliedDeAiRevision(null)
        setAppliedGeneratedRevision(null)
        setSelectedText('')
        setSelectedTextChapterId(null)
        editorSelectionRef.current = null
        form.resetFields()
        markSaved()
        void fetchChapters()
      }
    } catch (err: any) {
      message.error(err.message || '删除章节失败')
    }
  }

  const saveChapterOrder = async (nextChapters: ChapterItem[]) => {
    if (reordering || saveInFlightRef.current) return
    const previous = chapters
    const optimistic = nextChapters.map((chapter, index) => ({
      ...chapter,
      sort_order: (index + 1) * 1000,
    }))
    setChapters(optimistic)
    setReordering(true)
    try {
      const res = await apiClient.put<ApiResponse<{ items: ChapterItem[]; total: number }>>(
        `/projects/${projectId}/chapters/reorder`,
        { ids: optimistic.map((chapter) => chapter.id) },
      )
      setChapters(res.data.data.items)
      message.success('正文顺序已更新')
    } catch (err: any) {
      setChapters(previous)
      message.error(err.message || '调整正文顺序失败')
    } finally {
      setReordering(false)
    }
  }

  const moveChapterByOffset = (chapterId: string, offset: -1 | 1) => {
    const index = chapters.findIndex((chapter) => chapter.id === chapterId)
    const target = index + offset
    if (index < 0 || target < 0 || target >= chapters.length || reordering) return
    const next = [...chapters]
    ;[next[index], next[target]] = [next[target], next[index]]
    void saveChapterOrder(next)
  }

  const placeChapterBefore = (sourceId: string, targetId: string) => {
    if (sourceId === targetId || reordering) return
    const next = [...chapters]
    const sourceIndex = next.findIndex((chapter) => chapter.id === sourceId)
    if (sourceIndex < 0) return
    const [moved] = next.splice(sourceIndex, 1)
    const targetIndex = next.findIndex((chapter) => chapter.id === targetId)
    if (targetIndex < 0) return
    next.splice(targetIndex, 0, moved)
    void saveChapterOrder(next)
  }

  const restoreSnapshot = async (snapshotId: string) => {
    if (!selectedId || saveInFlightRef.current) return
    const owner = editorOwnerRef.current
    const revision = getEditRevision()
    const requestVersion = ++detailRequestVersionRef.current
    try {
      const res = await apiClient.post<ApiResponse<ChapterDetail>>(`/projects/${projectId}/chapters/${selectedId}/restore/${snapshotId}`)
      if (owner !== editorOwnerRef.current || revision !== getEditRevision()
        || requestVersion !== detailRequestVersionRef.current || pendingNewDraftRef.current) return
      setDetail(res.data.data)
      form.setFieldsValue({ title: res.data.data.title, outline_node_id: res.data.data.outline_node_id || undefined, content: res.data.data.content })
      setAppliedDeAiRevision(null)
      setAppliedGeneratedRevision(null)
      message.success('已恢复历史版本')
      markSaved()
      fetchSnapshots(selectedId)
      fetchChapters()
    } catch (err: any) {
      message.error(err.message || '恢复版本失败')
    }
  }

  const compareSnapshots = async () => {
    if (!selectedId || !fromSnapshotId || !toSnapshotId) return
    if (fromSnapshotId === toSnapshotId) { message.warning('请选择两个不同版本'); return }
    setDiffLoading(true)
    try {
      const res = await apiClient.get<ApiResponse<DiffResponse>>(`/projects/${projectId}/chapters/${selectedId}/snapshots/diff`, { from_snapshot_id: fromSnapshotId, to_snapshot_id: toSnapshotId })
      setDiff(res.data.data)
    } catch (err: any) {
      message.error(err.message || '版本对比失败')
    } finally {
      setDiffLoading(false)
    }
  }

  const deAiRequestIdRef = useRef(0)
  const qualityRequestIdRef = useRef(0)

  const resetDeAiDialog = () => {
    deAiRequestIdRef.current += 1
    setDeAiOpen(false)
    setDeAiPreview(null)
    setDeAiTarget(null)
    setDeAiLoading(false)
  }

  const resetQualityDialog = () => {
    qualityRequestIdRef.current += 1
    setQualityOpen(false)
    setQualityPreview(null)
    setQualityTarget(null)
    setQualityLoading(false)
  }

  useEffect(() => {
    deAiRequestIdRef.current += 1
    qualityRequestIdRef.current += 1
    setDeAiOpen(false)
    setDeAiPreview(null)
    setDeAiTarget(null)
    setDeAiLoading(false)
    setQualityOpen(false)
    setQualityPreview(null)
    setQualityTarget(null)
    setQualityLoading(false)
  }, [projectId, selectedId, activeEditorDraft?.draftId])

  const openQualityDialog = () => {
    const content = String(form.getFieldValue('content') || '')
    if (content.trim().length < 20) {
      message.warning('正文太短，请至少填写 20 个字符后再评分')
      return
    }
    if (modelOptions.length === 0) {
      message.warning('请先在模型与训练中启用一个可用模型')
      return
    }
    setQualityTarget({
      title: String(form.getFieldValue('title') || detail?.title || '未命名章节'),
      content,
    })
    setQualityModel(evaluationModels.defaultModel || modelOptions[0]?.value)
    setQualityPreview(null)
    setQualityOpen(true)
  }

  const generateQualityScore = async () => {
    if (!qualityTarget) return
    if (!qualityModel) {
      message.warning('请选择评分模型')
      return
    }
    const requestId = ++qualityRequestIdRef.current
    setQualityLoading(true)
    try {
      const res = await apiClient.post<ApiResponse<QualityScorePreview>>(
        activeEditorDraft
          ? `/projects/${projectId}/chapter-drafts/${activeEditorDraft.draftId}/quality-score-preview`
          : `/projects/${projectId}/chapters/${selectedId}/quality-score-preview`,
        { ...qualityTarget, model: qualityModel },
      )
      if (qualityRequestIdRef.current !== requestId) return
      setQualityPreview(res.data.data)
    } catch (err: any) {
      if (qualityRequestIdRef.current !== requestId) return
      message.error(err.message || '质量评分失败，正文未发生变化')
    } finally {
      if (qualityRequestIdRef.current === requestId) setQualityLoading(false)
    }
  }

  const openDeAiDialog = () => {
    const baseContent = String(form.getFieldValue('content') || '')
    if (!baseContent.trim()) {
      message.warning('请先填写章节正文')
      return
    }
    if (modelOptions.length === 0) {
      message.warning('请先在模型与训练中启用一个可用模型')
      return
    }

    const editor = getContentTextArea()
    const start = editor?.selectionStart ?? 0
    const end = editor?.selectionEnd ?? 0
    const selected = end > start ? baseContent.slice(start, end) : ''
    if (selected.trim() && selected.trim().length < 20) {
      message.warning('选中文字太短，请至少选择 20 个字符，或取消选区后处理整章')
      return
    }
    const useSelection = Boolean(selected.trim())
    setDeAiTarget({
      scope: useSelection ? 'selection' : 'chapter',
      baseContent,
      source: useSelection ? selected : baseContent,
      start: useSelection ? start : 0,
      end: useSelection ? end : baseContent.length,
    })
    setDeAiModel(writingModels.defaultModel || modelOptions[0]?.value)
    setDeAiPreview(null)
    setDeAiOpen(true)
  }

  const generateDeAiPreview = async () => {
    if (!deAiTarget) return
    if (!deAiModel) {
      message.warning('请选择执行模型')
      return
    }
    const requestId = ++deAiRequestIdRef.current
    setDeAiLoading(true)
    try {
      const previousRound = deAiPreview?.revision_round || (deAiPreview ? 1 : 0)
      const nextRound = Math.min(previousRound + 1, 3)
      const requestPayload = deAiPreview
        ? {
            content: deAiPreview.rewritten,
            original_content: deAiTarget.source,
            revision_round: nextRound,
            model: deAiModel,
          }
        : { content: deAiTarget.source, model: deAiModel }
      const res = await apiClient.post<ApiResponse<DeAiPreview>>(
        activeEditorDraft
          ? `/projects/${projectId}/chapter-drafts/${activeEditorDraft.draftId}/de-ai-preview`
          : `/projects/${projectId}/chapters/${selectedId}/de-ai-preview`,
        requestPayload,
      )
      if (deAiRequestIdRef.current !== requestId) return
      setDeAiPreview(res.data.data)
      if (res.data.data.audit_passed === false) {
        message.warning('候选稿已生成，但有系统审核提醒；原文未变，请对照后自行决定是否替换')
      }
    } catch (err: any) {
      if (deAiRequestIdRef.current !== requestId) return
      message.error(err.message || '去除 AI 味失败，原文未发生变化')
    } finally {
      if (deAiRequestIdRef.current === requestId) setDeAiLoading(false)
    }
  }

  const commitDeAiPreviewApplication = () => {
    if (!deAiTarget || !deAiPreview) return
    const nextContent = `${deAiTarget.baseContent.slice(0, deAiTarget.start)}${deAiPreview.rewritten}${deAiTarget.baseContent.slice(deAiTarget.end)}`
    form.setFieldValue('content', nextContent)
    setAppliedDeAiRevision({ before: deAiTarget.baseContent, after: nextContent })
    markDirty()
    setSelectedText('')
    setSelectedTextChapterId(null)
    editorSelectionRef.current = null
    resetDeAiDialog()
    message.success('候选稿已应用到编辑器；确认无误后再保存')
  }

  const applyDeAiPreview = () => {
    if (!deAiTarget || !deAiPreview) return
    if (deAiPreview.audit_passed !== false) {
      commitDeAiPreviewApplication()
      return
    }
    Modal.confirm({
      title: '候选稿有审核提醒，仍要替换吗？',
      content: '系统没有自动采用这份稿件，原文目前仍保持不变。请确认已对照阅读候选稿和审核提醒。',
      okText: '仍要替换到编辑器',
      cancelText: '继续对照',
      onOk: commitDeAiPreviewApplication,
    })
  }

  const undoAppliedDeAiRevision = () => {
    if (saveInFlightRef.current || !appliedDeAiRevision) return
    const restore = () => {
      if (saveInFlightRef.current) return
      form.setFieldValue('content', appliedDeAiRevision.before)
      setAppliedDeAiRevision(null)
      markDirty()
      message.success('已撤销本次去除 AI 味')
    }
    if (String(form.getFieldValue('content') || '') === appliedDeAiRevision.after) {
      restore()
      return
    }
    Modal.confirm({
      title: '撤销去除 AI 味并放弃后续编辑？',
      content: '应用候选稿后正文又有改动。继续撤销会一并放弃这些改动。',
      okText: '仍然撤销',
      cancelText: '保留正文',
      onOk: restore,
    })
  }

  const snapshotOptions = useMemo(() => snapshots.map((snapshot) => ({
    value: snapshot.id,
    label: `v${snapshot.version_number} · ${TRIGGER_LABEL[snapshot.trigger_type] || snapshot.trigger_type}`,
  })), [snapshots])

  const editorTitle = pendingNewDraft
    ? `${pendingNewDraft.title || '章节草稿'} · 未保存`
    : appliedGeneratedRevision?.draftVersion === pendingGeneratedDraftVersion
      ? `${detail?.title || '章节正文'} · 修订候选已应用`
    : creating ? '新建章节' : detail?.title || '章节正文'
  const canReviewCurrentText = Boolean(
    selectedId || pendingNewDraft,
  )
  const hasEditor = Boolean(creating || detail || pendingNewDraft)
  const catalogingRunning = Boolean(selectedId && catalogingStartedChapterId === selectedId)
  const filteredChapters = useMemo(() => {
    const query = chapterSearch.trim().toLowerCase()
    if (!query) return chapters
    return chapters.filter((chapter) => (
      chapter.title.toLowerCase().includes(query)
      || chapter.outline_path.some((segment) => segment.toLowerCase().includes(query))
    ))
  }, [chapterSearch, chapters])

  const revisionDiffParts = useMemo(() => {
    if (!revisionCompareOpen || !pendingRevisionDraft) return []
    return buildTextDiff(detail?.content || '', pendingRevisionDraft.content || '')
  }, [detail?.content, pendingRevisionDraft, revisionCompareOpen])

  const saveGuidanceProps = {
    creating,
    dirty: isDirty,
    hasTitle: Boolean(String(watchedTitle || '').trim()),
    catalogingRequired: Boolean(detail?.cataloging_required),
    catalogingRunning,
    busy: saving || discardingDraft,
  }

  return (
    <div className="writer-page" onKeyDownCapture={(event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return
      if (event.nativeEvent.isComposing) return
      event.preventDefault()
      if (event.repeat || !hasEditor || (!creating && !isDirty)) return
      void submitChapterSave('save_only')
    }}>
      <div className={`writer-shell${chapterListCollapsed ? ' writer-shell-focus' : ''}`}>
        {/* ── Left: Chapter List ── */}
        {!chapterListCollapsed && (
        <aside className="writer-chapter-panel">
          <div className="writer-panel-head">
            <Title level={4} style={{ margin: 0 }}><FileTextOutlined /> 章节</Title>
            <Space size={4}>
              <Tooltip title="收起章节目录（专注写作）">
                <Button
                  size="small"
                  type="text"
                  aria-label="收起章节目录"
                  icon={<MenuFoldOutlined />}
                  onClick={() => setChapterListCollapsed(true)}
                />
              </Tooltip>
              <Button size="small" aria-label="刷新章节列表" icon={<ReloadOutlined />} onClick={fetchChapters} loading={loading} />
              <Button size="small" type="primary" icon={<PlusOutlined />} aria-label="新建章节" disabled={saving} onClick={startCreate}>新建</Button>
            </Space>
          </div>
          {chapters.length > 3 && (
            <div className="writer-chapter-search">
              <Input
                allowClear
                size="small"
                prefix={<SearchOutlined />}
                placeholder="筛选章节标题或大纲…"
                aria-label="筛选章节"
                value={chapterSearch}
                onChange={(event) => setChapterSearch(event.target.value)}
              />
            </div>
          )}
          {pendingNewDraft && (
            <List
              className="writer-pending-draft-list"
              dataSource={[pendingNewDraft]}
              renderItem={(draft) => (
                <List.Item
                  className="writer-chapter-item writer-chapter-item-active writer-chapter-item-draft"
                  aria-label={`当前草稿：${draft.title || '未命名章节'}`}
                >
                  <List.Item.Meta
                    title={
                      <span className="writer-chapter-title" title={draft.title || '未命名章节'}>
                        {draft.title || '未命名章节'}
                      </span>
                    }
                    description={
                      <div className="writer-chapter-meta">
                        <Text type="secondary">AI 生成，尚未写入正式章节</Text>
                        <div className="writer-chapter-facts">
                          <span>{draft.wordCount} 字</span>
                          <Tag color="warning">未保存草稿</Tag>
                        </div>
                      </div>
                    }
                  />
                </List.Item>
              )}
            />
          )}
          <List
            loading={loading}
            dataSource={filteredChapters}
            locale={{
              emptyText: chapterSearch.trim()
                ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的章节" />
                : pendingNewDraft
                  ? null
                  : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无章节"><Button type="primary" icon={<PlusOutlined />} disabled={saving} onClick={startCreate}>新建章节</Button></Empty>,
            }}
            renderItem={(chapter) => (
              <List.Item
                className={`writer-chapter-item${!pendingNewDraft && chapter.id === selectedId ? ' writer-chapter-item-active' : ''}${chapter.id === dragOverChapterId ? ' writer-chapter-item-drag-over' : ''}`}
                role="button"
                tabIndex={0}
                aria-label={`打开章节：${chapter.title}`}
                aria-disabled={saving}
                title="拖动章节卡片，或使用上下按钮调整正文顺序"
                draggable={!loading && !reordering && !saving}
                onDragStart={(event) => {
                  setDraggedChapterId(chapter.id)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', chapter.id)
                }}
                onDragOver={(event) => {
                  if (!draggedChapterId || draggedChapterId === chapter.id) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  setDragOverChapterId(chapter.id)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  const sourceId = draggedChapterId || event.dataTransfer.getData('text/plain')
                  setDraggedChapterId(null)
                  setDragOverChapterId(null)
                  if (sourceId) placeChapterBefore(sourceId, chapter.id)
                }}
                onDragEnd={() => {
                  setDraggedChapterId(null)
                  setDragOverChapterId(null)
                }}
                onClick={() => selectChapter(chapter.id)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  selectChapter(chapter.id)
                }}
              >
                <div className="writer-chapter-order-controls" aria-label={`调整章节顺序：${chapter.title}`}>
                  <Tooltip title={chapterSearch.trim() ? '清空筛选后可调整顺序' : '上移'}>
                    <Button
                      type="text"
                      size="small"
                      icon={<ArrowUpOutlined />}
                      aria-label={`上移章节：${chapter.title}`}
                      disabled={Boolean(chapterSearch.trim()) || chapters.findIndex((item) => item.id === chapter.id) <= 0 || reordering || saving}
                      onClick={(event) => {
                        event.stopPropagation()
                        moveChapterByOffset(chapter.id, -1)
                      }}
                    />
                  </Tooltip>
                  <Tooltip title={chapterSearch.trim() ? '清空筛选后可调整顺序' : '下移'}>
                    <Button
                      type="text"
                      size="small"
                      icon={<ArrowDownOutlined />}
                      aria-label={`下移章节：${chapter.title}`}
                      disabled={Boolean(chapterSearch.trim()) || chapters.findIndex((item) => item.id === chapter.id) >= chapters.length - 1 || reordering || saving}
                      onClick={(event) => {
                        event.stopPropagation()
                        moveChapterByOffset(chapter.id, 1)
                      }}
                    />
                  </Tooltip>
                </div>
                <List.Item.Meta
                  title={<span className="writer-chapter-title" title={chapter.title}>{chapter.title}</span>}
                  description={
                    <div className="writer-chapter-meta">
                      <Text type="secondary" ellipsis title={chapter.outline_path.join(' / ')}>{chapter.outline_path.length > 0 ? chapter.outline_path.join(' / ') : '未关联大纲'}</Text>
                      <div className="writer-chapter-facts">
                        <span>{chapter.word_count} 字</span>
                        <span>v{chapter.current_version}</span>
                        {chapter.cataloging_required ? (
                          <Tag color={catalogingStartedChapterId === chapter.id ? 'processing' : 'warning'}>
                            {catalogingStartedChapterId === chapter.id ? '建档中' : '待建档'}
                          </Tag>
                        ) : chapter.outline_status && (
                          <Tag color={STATUS_COLOR[chapter.outline_status] || 'default'}>{chapterStatusLabel(chapter.outline_status)}</Tag>
                        )}
                      </div>
                    </div>
                  }
                />
              </List.Item>
            )}
          />
        </aside>
        )}

        {/* ── Center: Editor ── */}
        <main className="writer-editor">
          <div className="writer-editor-sticky">
          <div className="writer-editor-head">
            <div className="writer-editor-heading">
              <Space size={8} align="center">
                {chapterListCollapsed && (
                  <Tooltip title="展开章节目录">
                    <Button
                      size="small"
                      aria-label="展开章节目录"
                      icon={<MenuUnfoldOutlined />}
                      onClick={() => setChapterListCollapsed(false)}
                    />
                  </Tooltip>
                )}
                <Title level={4} className="writer-editor-title" title={editorTitle}>{editorTitle}</Title>
              </Space>
              {(detail || pendingNewDraft || creating || saveStatus === 'error') && (
                <Space size={8} wrap>
                  {detail && !creating && (
                    <Space size={[8, 0]} wrap>
                      <Text type="secondary">{detail.word_count} 字 · v{detail.current_version}</Text>
                      <Text type="secondary" style={{ whiteSpace: 'nowrap' }}>最近更新（本地时间）：{formatApiDateTime(detail.updated_at) || '时间未记录'}</Text>
                    </Space>
                  )}
                  <SaveStatusIndicator
                    status={creating && saveStatus === 'saved' ? 'dirty' : saveStatus}
                    label={creating && saveStatus === 'saved' ? '尚未保存' : undefined}
                    error={saveError}
                  />
                </Space>
              )}
            </div>
            <Space wrap className="writer-editor-actions">
              <Tooltip title="不离开编辑器，快速查阅本章大纲、角色与世界观设定">
                <Button
                  icon={<BookOutlined />}
                  onClick={() => setQuickRefOpen(true)}
                >
                  速查设定
                </Button>
              </Tooltip>
              {pendingGeneratedDraft && (
                <Button
                  danger
                  icon={<DeleteOutlined />}
                  loading={discardingDraft}
                  disabled={saving}
                  onClick={confirmDiscardGeneratedChapterDraft}
                >
                  丢弃草稿
                </Button>
              )}
              {canReviewCurrentText && (
                <Tooltip title={modelOptions.length === 0 ? '请先启用一个可用模型' : '按编辑器中的当前整章评分；只读，不修改正文'}>
                  <Button
                    icon={<AuditOutlined />}
                    disabled={saving || String(watchedContent || '').trim().length < 20 || modelOptions.length === 0}
                    loading={qualityLoading}
                    onClick={openQualityDialog}
                  >
                    质量评分
                  </Button>
                </Tooltip>
              )}
              {canReviewCurrentText && (
                <Tooltip title={modelOptions.length === 0 ? '请先启用一个可用模型' : '有选中文本时处理选段，否则处理整章'}>
                  <Button
                    icon={<HighlightOutlined />}
                    disabled={saving || !String(watchedContent || '').trim() || modelOptions.length === 0}
                    loading={deAiLoading}
                    onClick={openDeAiDialog}
                  >
                    去除 AI 味
                  </Button>
                </Tooltip>
              )}
              {selectedId && !creating && (
                <Dropdown
                  trigger={['click']}
                  placement="bottomRight"
                  menu={{
                    items: [{ key: 'delete', danger: true, icon: <DeleteOutlined />, label: '删除本章' }],
                    onClick: ({ key }) => {
                      if (key === 'delete') confirmDeleteChapter()
                    },
                  }}
                >
                  <Button disabled={saving} icon={<MoreOutlined />} aria-label={`章节操作：${detail?.title || editorTitle}`}>
                    章节操作
                  </Button>
                </Dropdown>
              )}
            </Space>
          </div>

          {hasEditor && (
            <div className="writer-save-bar">
              {!catalogingError && <WriterSaveGuidance {...saveGuidanceProps} />}
              <WriterSaveActions
                {...saveGuidanceProps}
                hasEditor={hasEditor}
                saveMode={saveMode}
                onSave={(mode) => void submitChapterSave(mode)}
              />
            </div>
          )}
          </div>

          {!creating && !detail && chapters.length === 0 ? (
            <Alert type="info" showIcon message="先创建一个章节，正文和版本历史会从这里开始。" />
          ) : (
            <>
              {catalogingError && !pendingNewDraft && (
                <Alert
                  type="error"
                  showIcon
                  message={isDirty ? '上次建档未完成，当前修改尚未保存' : '正文已保存，建档未完成'}
                  description={`${catalogingError}。${isDirty ? '可以先保存正文；也可以点击“保存并建档”保存修改后重试。' : '可以点击“开始建档”重试；不会重新生成或丢失已保存正文。'}`}
                  style={{ marginBottom: 16 }}
                />
              )}
              {pendingRevisionDraft && (
                <Alert
                  type={revisionTargetLoaded && !revisionVersionMatches ? 'error' : 'warning'}
                  showIcon
                  message={
                    appliedGeneratedRevision?.draftVersion === pendingGeneratedDraftVersion
                      ? 'AI 修订候选已应用，尚未保存'
                      : revisionTargetLoaded && !revisionVersionMatches
                        ? 'AI 修订候选与当前章节版本冲突'
                        : 'AI 已生成一份独立的章节修订候选'
                  }
                  description={
                    revisionTargetLoaded && !revisionVersionMatches
                      ? `候选基于 v${pendingRevisionDraft.baseChapterVersion ?? '?'}，当前为 v${detail?.current_version ?? '?'}。系统不会覆盖正文；请重新生成或人工合并。`
                      : '候选不会自动覆盖正式正文。请先对比，再应用到编辑器；只有作者点击保存后才会生成新版本快照。'
                  }
                  action={(
                    <Space wrap>
                      {!revisionTargetLoaded && (
                        <Button size="small" disabled={saving} onClick={openRevisionTarget}>打开目标章节</Button>
                      )}
                      {revisionTargetLoaded && (
                        <Button size="small" icon={<DiffOutlined />} onClick={() => setRevisionCompareOpen(true)}>
                          对比候选
                        </Button>
                      )}
                      {revisionVersionMatches && appliedGeneratedRevision?.draftVersion !== pendingGeneratedDraftVersion && (
                        <Button size="small" type="primary" disabled={saving} onClick={applyGeneratedRevision}>应用到编辑器</Button>
                      )}
                      {appliedGeneratedRevision?.draftVersion === pendingGeneratedDraftVersion && (
                        <Button size="small" disabled={saving} onClick={undoGeneratedRevision}>撤销应用</Button>
                      )}
                    </Space>
                  )}
                />
              )}
              {appliedDeAiRevision && (
                <Alert
                  className="writer-de-ai-applied"
                  type="info"
                  showIcon
                  message="去除 AI 味候选稿已应用，尚未保存"
                  description="请通读确认；保存后会生成一个可恢复的版本快照。"
                  action={<Button size="small" disabled={saving} onClick={undoAppliedDeAiRevision}>撤销应用</Button>}
                />
              )}
              {pendingNewDraft && (
                <Alert
                  type="warning"
                  showIcon
                  message="AI 草稿尚未保存"
                  description="你可以直接告诉作品助手如何修改当前草稿，修改结果仍保留在这份未保存草稿中。评分和去除 AI 味也会读取编辑器当前内容；建档完成前 AI 不会继续下一章。"
                />
              )}
              <Form form={form} layout="vertical" disabled={saving || discardingDraft} onFinish={saveChapter} onValuesChange={markDirty}>
                <div className="writer-form-grid">
                  <Form.Item name="title" label="标题" rules={[{ required: true, message: '请输入章节标题' }]}>
                    <Input placeholder="例如：第一章 风祭前夜" maxLength={200} />
                  </Form.Item>
                  <Form.Item name="outline_node_id" label="关联大纲">
                    <Select allowClear showSearch optionFilterProp="label" options={outlineOptions} placeholder="选择大纲节点" />
                  </Form.Item>
                </div>
                {detail?.summary_text && !creating && (
                  <Collapse
                  className="writer-summary"
                  size="small"
                  items={[{
                    key: 'summary',
                    label: <Space size={8}><Text strong>章节摘要</Text><Text type="secondary">{(detail.key_events || []).length} 个关键事件</Text></Space>,
                    children: (
                      <div>
                        <Paragraph style={{ marginBottom: detail.key_events?.length ? 8 : 0, whiteSpace: 'pre-wrap' }}>
                          {detail.summary_text}
                        </Paragraph>
                        {(detail.key_events || []).length > 0 && (
                          <Space wrap>
                            {(detail.key_events || []).slice(0, 8).map((event, index) => (
                              <Tag key={`${event}-${index}`}>{event}</Tag>
                            ))}
                          </Space>
                        )}
                      </div>
                    ),
                  }]}
                  />
                )}
                <Form.Item name="content" label="正文">
                  <TextArea
                  className="writer-content-input"
                  placeholder="开始写这一章"
                  autoSize={{ minRows: 18, maxRows: 28 }}
                  showCount
                  onSelect={captureEditorSelection}
                  onMouseUp={captureEditorSelection}
                  onBlur={captureEditorSelection}
                  onKeyUp={captureEditorSelection}
                  />
                </Form.Item>
              </Form>
            </>
          )}

          {/* ── Version History ── */}
          <section className="writer-history-section" aria-label="版本历史">
            <Collapse
              items={[{
                key: 'versions',
                label: <Space><HistoryOutlined /><Text strong>版本历史</Text><Tag>{snapshots.length}</Tag></Space>,
                children: (
                  <>
                    <div className="writer-history-head">
                      <Text type="secondary">对比历史快照，或在不满意时恢复到旧版本。</Text>
                      <Space wrap>
                        <Select value={fromSnapshotId} options={snapshotOptions} onChange={setFromSnapshotId} placeholder="起始版本" style={{ width: 180 }} />
                        <Select value={toSnapshotId} options={snapshotOptions} onChange={setToSnapshotId} placeholder="目标版本" style={{ width: 180 }} />
                        <Button icon={<DiffOutlined />} loading={diffLoading} disabled={snapshots.length < 2} onClick={compareSnapshots}>对比</Button>
                      </Space>
                    </div>
                    {snapshots.length === 0 ? (
                      <Text type="secondary">保存一次正文后，这里会出现版本快照。</Text>
                    ) : (
                      <Timeline className="writer-snapshot-timeline" items={snapshots.map((snapshot) => ({
                        children: (
                          <div className="writer-snapshot-row">
                            <div><Text strong>v{snapshot.version_number}</Text>
                              <Text type="secondary"> · {TRIGGER_LABEL[snapshot.trigger_type] || snapshot.trigger_type} · {snapshot.word_count} 字 · 版本时间（本地）：{formatApiDateTime(snapshot.created_at) || '时间未记录'}</Text></div>
                            <Popconfirm disabled={saving} title="恢复此版本" description="当前正文会被替换，并生成一条新的恢复快照。" okText="恢复" cancelText="取消" onConfirm={() => restoreSnapshot(snapshot.id)}>
                              <Button size="small" disabled={saving} icon={<RollbackOutlined />}>恢复</Button>
                            </Popconfirm>
                          </div>
                        ),
                      }))} />
                    )}
                    {diff && (
                      <div className="writer-diff-panel">
                        <div className="writer-diff-summary">
                          <Text strong>v{diff.from_snapshot.version_number} → v{diff.to_snapshot.version_number}</Text>
                          <Tag color={diff.total_changes > 0 ? 'orange' : 'green'}>{diff.total_changes} 处变更</Tag>
                        </div>
                        {diff.changes.filter((change) => change.type !== 'equal').map((change, index) => (
                          <div className="writer-diff-change" key={`${change.type}-${index}`}>
                            <Tag color={change.type === 'insert' ? 'green' : change.type === 'delete' ? 'red' : 'orange'}>{DIFF_TYPE_LABEL[change.type] || change.type}</Tag>
                            <div className="writer-diff-columns">
                              <pre className="writer-diff-block writer-diff-old">{change.from_lines.length > 0 ? change.from_lines.join('\n') : ' '}</pre>
                              <pre className="writer-diff-block writer-diff-new">{change.to_lines.length > 0 ? change.to_lines.join('\n') : ' '}</pre>
                            </div>
                          </div>
                        ))}
                        {diff.total_changes === 0 && <Paragraph>两个版本没有正文差异。</Paragraph>}
                      </div>
                    )}
                  </>
                ),
              }]}
            />
          </section>
        </main>

      </div>

      <WriterReviewDialogs
        modelOptions={modelOptions}
        modelsLoading={modelsLoading}
        quality={{
          open: qualityOpen,
          loading: qualityLoading,
          model: qualityModel,
          target: qualityTarget,
          preview: qualityPreview,
          onModelChange: setQualityModel,
          onClose: resetQualityDialog,
          onGenerate: generateQualityScore,
        }}
        deAi={{
          open: deAiOpen,
          loading: deAiLoading,
          model: deAiModel,
          target: deAiTarget,
          preview: deAiPreview,
          onModelChange: setDeAiModel,
          onClose: resetDeAiDialog,
          onGenerate: generateDeAiPreview,
          onApply: applyDeAiPreview,
        }}
      />
      <QuickReferenceDrawer
        projectId={projectId}
        open={quickRefOpen}
        activeOutlineNodeId={detail?.outline_node_id || pendingGeneratedDraft?.outlineNodeId || null}
        onClose={() => setQuickRefOpen(false)}
      />
      <Modal
        title="正式正文与 AI 修订候选对比"
        open={revisionCompareOpen}
        onCancel={() => setRevisionCompareOpen(false)}
        footer={null}
        width={1100}
      >
        <div className="writer-diff-summary" style={{ marginBottom: 12 }}>
          <Text strong>
            当前正式正文（v{detail?.current_version ?? '?'}） → 修订候选（基于 v{pendingRevisionDraft?.baseChapterVersion ?? '?'}）
          </Text>
          <Space size={6}>
            <Tag color="red">删除</Tag>
            <Tag color="green">新增</Tag>
          </Space>
        </div>
        <div className="writer-diff-inline">
          {revisionDiffParts.map((part, idx) => {
            if (part.kind === 'added') {
              return <ins key={idx} className="writer-diff-ins">{part.text}</ins>
            }
            if (part.kind === 'removed') {
              return <del key={idx} className="writer-diff-del">{part.text}</del>
            }
            return <span key={idx}>{part.text}</span>
          })}
        </div>
      </Modal>
    </div>
  )
}

export default WriterPage
