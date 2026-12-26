import { formatApiDateTime } from '../utils/dateTime'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Button,
  Empty,
  Input,
  InputNumber,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
  Modal,
  Popconfirm,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  ApartmentOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  EnvironmentOutlined,
  GlobalOutlined,
  HistoryOutlined,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined,
  StopOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UndoOutlined,
} from '@ant-design/icons'
import { apiClient } from '../api/client'
import { SaveStatusIndicator } from '../components/interaction'
import { useAiPanelContext } from '../contexts/AiPanelContext'
import { useUnsavedGuard } from '../hooks/useUnsavedGuard'
import './WorldbuildingPage.css'

const { Paragraph, Text, Title } = Typography

type Dimension = 'geography' | 'history' | 'factions' | 'power_system' | 'races' | 'culture'
type WorldbuildingStatus = 'active' | 'superseded' | 'archived' | 'draft'

interface ApiResponse<T> {
  code: number
  message: string
  data: T
}

interface WorldbuildingEntry {
  id: string
  project_id: string
  dimension: Dimension
  title: string
  content: string
  status?: WorldbuildingStatus | null
  sort_order: number
  created_at: string
  updated_at: string
}

interface WorldbuildingListResponse {
  grouped: Record<Dimension, WorldbuildingEntry[]>
  total: number
}

interface DraftEntry {
  title: string
  content: string
  sort_order: number
}

interface WorldbuildingPageProps {
  projectId: string
}

const NEW_ROW_ID = '__new__'

const STATUS_LABELS: Record<WorldbuildingStatus, string> = {
  active: '当前',
  superseded: '旧版',
  archived: '已归档',
  draft: '草稿',
}

const STATUS_COLORS: Record<WorldbuildingStatus, string> = {
  active: 'green',
  superseded: 'default',
  archived: 'default',
  draft: 'gold',
}

function entryStatus(entry: WorldbuildingEntry): WorldbuildingStatus {
  return entry.status || 'active'
}

const DIMENSIONS: Array<{ key: Dimension; label: string; icon: JSX.Element; tooltip: string }> = [
  { key: 'geography', label: '地理', icon: <EnvironmentOutlined />, tooltip: '地图、地名、气候、地标、地理特征' },
  { key: 'history', label: '历史', icon: <HistoryOutlined />, tooltip: '重大事件、朝代更替、传说、历史人物' },
  { key: 'factions', label: '势力', icon: <TeamOutlined />, tooltip: '组织、门派、国家、家族、阵营' },
  { key: 'power_system', label: '规则体系', icon: <ThunderboltOutlined />, tooltip: '修炼体系、魔法规则、科技树、超自然法则' },
  { key: 'races', label: '种族', icon: <ApartmentOutlined />, tooltip: '人类、精灵、兽人等种族及其特征与文化差异' },
  { key: 'culture', label: '文化', icon: <GlobalOutlined />, tooltip: '语言、习俗、信仰、饮食、服饰、社会制度' },
]

const EMPTY_GROUPED = DIMENSIONS.reduce((acc, item) => {
  acc[item.key] = []
  return acc
}, {} as Record<Dimension, WorldbuildingEntry[]>)

function WorldbuildingPage({ projectId }: WorldbuildingPageProps) {
  const [activeDimension, setActiveDimension] = useState<Dimension>('geography')
  const [entriesByDimension, setEntriesByDimension] = useState<Record<Dimension, WorldbuildingEntry[]>>({
    ...EMPTY_GROUPED,
  })
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [includeInactive, setIncludeInactive] = useState(false)
  const [creating, setCreating] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<DraftEntry>({ title: '', content: '', sort_order: 0 })

  const { refreshKey } = useAiPanelContext()
  const {
    saveStatus,
    saveError,
    markDirty,
    markSaved,
    markSaving,
    markSaveFailed,
    confirmLeave,
  } = useUnsavedGuard()

  const [contentModal, setContentModal] = useState<WorldbuildingEntry | null>(null)
  const fetchRequestRef = useRef(0)

  const fetchEntries = useCallback(async () => {
    const requestId = ++fetchRequestRef.current
    setLoading(true)
    try {
      const query = includeInactive ? '?include_inactive=true' : ''
      const res = await apiClient.get<ApiResponse<WorldbuildingListResponse>>(
        `/projects/${projectId}/worldbuilding${query}`
      )
      if (requestId === fetchRequestRef.current) {
        setEntriesByDimension({ ...EMPTY_GROUPED, ...res.data.data.grouped })
      }
    } catch (err: any) {
      if (requestId === fetchRequestRef.current) {
        message.error(err.message || '获取世界观条目失败')
      }
    } finally {
      if (requestId === fetchRequestRef.current) {
        setLoading(false)
      }
    }
  }, [includeInactive, projectId])

  useEffect(() => {
    fetchEntries()
  }, [fetchEntries])

  // Refresh data when AI applies changes
  useEffect(() => {
    if (refreshKey > 0) {
      fetchEntries()
    }
  }, [fetchEntries, refreshKey])

  const currentEntries = entriesByDimension[activeDimension] || []

  const startCreate = () => {
    confirmLeave(() => {
      const nextSortOrder = currentEntries.length
      setCreating(true)
      setEditingId(NEW_ROW_ID)
      setDraft({ title: '', content: '', sort_order: nextSortOrder })
    })
  }

  const startEdit = (entry: WorldbuildingEntry) => {
    confirmLeave(() => {
      setCreating(false)
      setEditingId(entry.id)
      setDraft({
        title: entry.title,
        content: entry.content,
        sort_order: entry.sort_order,
      })
    })
  }

  const updateDraft = (patch: Partial<DraftEntry>) => {
    setDraft((prev) => ({ ...prev, ...patch }))
    markDirty()
  }

  const cancelEdit = () => {
    setCreating(false)
    setEditingId(null)
    setDraft({ title: '', content: '', sort_order: 0 })
    markSaved()
  }

  const saveDraft = async () => {
    if (!draft.title.trim()) {
      message.warning('请输入条目标题')
      return
    }
    if (!draft.content.trim()) {
      message.warning('请输入条目内容')
      return
    }

    setSaving(true)
    markSaving()
    try {
      const payload = {
        dimension: activeDimension,
        title: draft.title.trim(),
        content: draft.content.trim(),
        sort_order: draft.sort_order,
      }

      if (creating) {
        await apiClient.post(`/projects/${projectId}/worldbuilding`, payload)
      } else if (editingId) {
        await apiClient.put(`/projects/${projectId}/worldbuilding/${editingId}`, payload)
      }

      markSaved()
      cancelEdit()
      fetchEntries()
    } catch (err: any) {
      markSaveFailed(err.message || '保存世界观条目失败')
    } finally {
      setSaving(false)
    }
  }

  const deleteEntry = async (entryId: string) => {
    try {
      await apiClient.delete(`/projects/${projectId}/worldbuilding/${entryId}`)
      message.success('世界观条目已移至回收站，7 天内可恢复')
      fetchEntries()
    } catch (err: any) {
      message.error(err.message || '删除世界观条目失败')
    }
  }

  const updateEntryStatus = async (
    entry: WorldbuildingEntry,
    status: Extract<WorldbuildingStatus, 'active' | 'superseded'>,
  ) => {
    try {
      await apiClient.put(`/projects/${projectId}/worldbuilding/${entry.id}`, { status })
      message.success(status === 'active' ? '世界观条目已恢复' : '已标记为旧版，不再用于后续创作')
      if (contentModal?.id === entry.id) setContentModal(null)
      await fetchEntries()
    } catch (err: any) {
      message.error(err.message || '更新世界观条目状态失败')
    }
  }

  const changeHistoryVisibility = (checked: boolean) => {
    confirmLeave(() => {
      setCreating(false)
      setEditingId(null)
      setDraft({ title: '', content: '', sort_order: 0 })
      markSaved()
      setIncludeInactive(checked)
    })
  }

  const dataSourceForDimension = (dimension: Dimension) => {
    const entries = entriesByDimension[dimension] || []
    if (!creating || dimension !== activeDimension) return entries
    return [
      {
        id: NEW_ROW_ID,
        project_id: projectId,
        dimension,
        title: '',
        content: '',
        status: 'active',
        sort_order: draft.sort_order,
        created_at: '',
        updated_at: '',
      } as WorldbuildingEntry,
      ...entries,
    ]
  }

  const columns: ColumnsType<WorldbuildingEntry> = [
    {
      title: '条目',
      dataIndex: 'title',
      width: 220,
      render: (_value, record) => {
        const isEditing = editingId === record.id
        if (isEditing) {
          return (
            <Input
              value={draft.title}
              onChange={(event) => updateDraft({ title: event.target.value })}
              placeholder="例如：北境雪原"
              maxLength={200}
            />
          )
        }
        return <Text strong>{record.title}</Text>
      },
    },
    {
      title: '内容',
      dataIndex: 'content',
      render: (_value, record) => {
        const isEditing = editingId === record.id
        if (isEditing) {
          return (
            <Input.TextArea
              value={draft.content}
              onChange={(event) => updateDraft({ content: event.target.value })}
              placeholder="写下这条设定的规则、历史、限制与剧情钩子"
              autoSize={{ minRows: 3, maxRows: 8 }}
              showCount
            />
          )
        }
        return (
          <div>
            <Paragraph ellipsis={{ rows: 2 }} style={{ marginBottom: 0 }}>{record.content}</Paragraph>
            <Button type="link" size="small" onClick={() => setContentModal(record)}>展开</Button>
          </div>
        )
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 88,
      render: (_value, record) => {
        const status = entryStatus(record)
        return <Tag color={STATUS_COLORS[status]}>{STATUS_LABELS[status]}</Tag>
      },
    },
    {
      title: '排序',
      dataIndex: 'sort_order',
      width: 96,
      render: (_value, record) => {
        const isEditing = editingId === record.id
        if (isEditing) {
          return (
            <InputNumber
              min={0}
              value={draft.sort_order}
              onChange={(value) => updateDraft({ sort_order: Number(value || 0) })}
              style={{ width: 72 }}
            />
          )
        }
        return record.sort_order
      },
    },
    {
      title: '更新',
      dataIndex: 'updated_at',
      width: 130,
      render: (value: string) => (value ? new Date(value).toLocaleDateString('zh-CN') : '新建中'),
    },
    {
      title: '操作',
      key: 'actions',
      width: 200,
      render: (_value, record) => {
        const isEditing = editingId === record.id
        if (isEditing) {
          return (
            <Space size={4}>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                size="small"
                loading={saving}
                onClick={saveDraft}
              />
              <Button icon={<CloseOutlined />} size="small" onClick={cancelEdit} />
            </Space>
          )
        }
        const status = entryStatus(record)
        return (
          <Space size={4}>
            <Button
              icon={<EditOutlined />}
              size="small"
              onClick={() => startEdit(record)}
              disabled={!!editingId || status !== 'active'}
              aria-label={`编辑${record.title}`}
            />
            {status === 'active' ? (
              <Popconfirm
                title="标记为旧版"
                description="该条目会保留供审计，但不会再进入后续创作上下文。"
                okText="标记旧版"
                cancelText="取消"
                onConfirm={() => updateEntryStatus(record, 'superseded')}
              >
                <Tooltip title="标记为旧版并停止用于创作">
                  <Button
                    icon={<StopOutlined />}
                    size="small"
                    disabled={!!editingId}
                    aria-label={`标记${record.title}为旧版`}
                  />
                </Tooltip>
              </Popconfirm>
            ) : (
              <Tooltip title="恢复为当前设定">
                <Button
                  icon={<UndoOutlined />}
                  size="small"
                  disabled={!!editingId}
                  onClick={() => updateEntryStatus(record, 'active')}
                  aria-label={`恢复${record.title}`}
                />
              </Tooltip>
            )}
            <Popconfirm
              title="删除条目"
              description="这条世界观设定将移至回收站，7 天内可恢复。"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={() => deleteEntry(record.id)}
            >
              <Button icon={<DeleteOutlined />} size="small" danger disabled={!!editingId} />
            </Popconfirm>
          </Space>
        )
      },
    },
  ]


  return (
    <div className="worldbuilding-page">
      <div className="worldbuilding-shell">
        <section className="worldbuilding-main">
          <div className="worldbuilding-toolbar">
            <Space size={8} wrap>
              <Title level={4} style={{ margin: 0 }}>世界观</Title>
              {editingId && <SaveStatusIndicator status={saveStatus} error={saveError} />}
            </Space>
            <Space>
              <Space size={6}>
                <Switch
                  size="small"
                  checked={includeInactive}
                  onChange={changeHistoryVisibility}
                  aria-label="显示历史条目"
                />
                <Text type="secondary">显示历史条目</Text>
              </Space>
              <Button icon={<ReloadOutlined />} onClick={fetchEntries} loading={loading}>
                刷新
              </Button>
              <Button type="primary" icon={<PlusOutlined />} onClick={startCreate} disabled={!!editingId}>
                新增条目
              </Button>
            </Space>
          </div>

          <Tabs
            activeKey={activeDimension}
            onChange={(key) => {
              if (key === activeDimension) return
              confirmLeave(() => {
                cancelEdit()
                setActiveDimension(key as Dimension)
              })
            }}
            style={{ padding: '0 16px 16px' }}
            items={DIMENSIONS.map((dimension) => ({
              key: dimension.key,
              label: (
                <Tooltip title={dimension.tooltip}>
                  <Space size={6}>
                    {dimension.icon}
                    {dimension.label}
                    <Tag>{entriesByDimension[dimension.key]?.length || 0}</Tag>
                  </Space>
                </Tooltip>
              ),
              children: (
                <Table
                  rowKey="id"
                  columns={columns}
                  dataSource={dataSourceForDimension(dimension.key)}
                  rowClassName={(record) => (
                    entryStatus(record) === 'active' ? '' : 'worldbuilding-row-inactive'
                  )}
                  loading={loading}
                  pagination={{
                    pageSize: 10,
                    showSizeChanger: true,
                    pageSizeOptions: ['10', '20', '50'],
                    showTotal: (total) => `共 ${total} 条`,
                    size: 'small',
                  }}
                  locale={{
                    emptyText: (
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description="暂无条目"
                      >
                        <Button type="primary" icon={<PlusOutlined />} onClick={startCreate}>
                          新增条目
                        </Button>
                      </Empty>
                    ),
                  }}
                />
              ),
            }))}
          />
        </section>
      </div>

      <Modal
        title={
          contentModal && (
            <div>
              <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 4 }}>{contentModal.title}</div>
              <Space size={12}>
                <Tag icon={DIMENSIONS.find((d) => d.key === contentModal.dimension)?.icon}>
                  {DIMENSIONS.find((d) => d.key === contentModal.dimension)?.label}
                </Tag>
                <Tag color={STATUS_COLORS[entryStatus(contentModal)]}>
                  {STATUS_LABELS[entryStatus(contentModal)]}
                </Tag>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  更新于 {(formatApiDateTime(contentModal.updated_at) || '时间未记录')}
                </Text>
              </Space>
            </div>
          )
        }
        open={!!contentModal}
        onCancel={() => setContentModal(null)}
        footer={null}
        width={720}
        style={{ top: 32 }}
      >
        <div
          style={{
            maxHeight: 'calc(100vh - 240px)',
            overflowY: 'auto',
            whiteSpace: 'pre-wrap',
            lineHeight: 1.9,
            fontSize: 15,
            color: 'var(--ant-color-text)',
            paddingTop: 8,
          }}
        >
          {contentModal?.content}
        </div>
      </Modal>
    </div>
  )
}

export default WorldbuildingPage
