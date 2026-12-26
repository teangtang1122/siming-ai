import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Empty, Input, Spin, Tabs, Tag, Typography } from 'antd'
import { BookOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { apiClient } from '../../api/client'

const { Paragraph, Text } = Typography

interface OutlineNodeRef {
  id: string
  title: string
  node_type?: string
  summary?: string | null
  content?: string | null
  chapter_number?: number | null
}

interface CharacterRef {
  id: string
  name: string
  role_type?: string | null
  background?: string | null
  personality?: string | null
  current_status?: string | null
  goals?: string | null
}

interface WorldbuildingRef {
  id: string
  title: string
  dimension?: string | null
  summary?: string | null
  content?: string | null
}

const ROLE_LABELS: Record<string, string> = {
  protagonist: '主角',
  deuteragonist: '重要配角',
  antagonist: '反派',
  supporting: '配角',
  minor: '龙套',
}

const NODE_TYPE_LABELS: Record<string, string> = {
  volume: '卷',
  chapter: '章',
  scene: '场景',
  arc: '篇',
}

interface QuickReferenceDrawerProps {
  projectId: string
  open: boolean
  activeOutlineNodeId?: string | null
  onClose: () => void
}

export function QuickReferenceDrawer({
  projectId,
  open,
  activeOutlineNodeId,
  onClose,
}: QuickReferenceDrawerProps) {
  const [activeTab, setActiveTab] = useState<'outline' | 'characters' | 'world'>('outline')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null)
  const [outlines, setOutlines] = useState<OutlineNodeRef[]>([])
  const [characters, setCharacters] = useState<CharacterRef[]>([])
  const [worldEntries, setWorldEntries] = useState<WorldbuildingRef[]>([])

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const [outlineRes, charRes, worldRes] = await Promise.all([
        apiClient.get<{ data: { flat?: OutlineNodeRef[] } }>(`/projects/${projectId}/outline`),
        apiClient.get<{ data: { items?: CharacterRef[] } }>(`/projects/${projectId}/characters`),
        apiClient.get<{ data: { grouped?: Record<string, WorldbuildingRef[]> } }>(`/projects/${projectId}/worldbuilding`),
      ])
      setOutlines(outlineRes.data.data?.flat || [])
      setCharacters(charRes.data.data?.items || [])
      const grouped = worldRes.data.data?.grouped || {}
      const flattened: WorldbuildingRef[] = []
      for (const [dimension, entries] of Object.entries(grouped)) {
        for (const entry of entries || []) {
          flattened.push({ ...entry, dimension: entry.dimension || dimension })
        }
      }
      setWorldEntries(flattened)
      setLoadedProjectId(projectId)
    } catch {
      // Keep previous cached data if refresh fails.
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    if (!open) return
    if (loadedProjectId !== projectId) {
      void loadData()
    }
  }, [open, loadedProjectId, projectId, loadData])

  const needle = query.trim().toLowerCase()

  const filteredOutlines = useMemo(() => {
    const list = outlines.filter((node) => {
      if (!needle) return true
      return `${node.title} ${node.summary || ''} ${node.content || ''}`.toLowerCase().includes(needle)
    })
    if (!activeOutlineNodeId) return list
    return [...list].sort((a, b) => (a.id === activeOutlineNodeId ? -1 : b.id === activeOutlineNodeId ? 1 : 0))
  }, [outlines, needle, activeOutlineNodeId])

  const filteredCharacters = useMemo(() => (
    characters.filter((item) => {
      if (!needle) return true
      return `${item.name} ${item.background || ''} ${item.personality || ''} ${item.current_status || ''} ${item.goals || ''}`
        .toLowerCase()
        .includes(needle)
    })
  ), [characters, needle])

  const filteredWorld = useMemo(() => (
    worldEntries.filter((item) => {
      if (!needle) return true
      return `${item.title} ${item.dimension || ''} ${item.summary || ''} ${item.content || ''}`
        .toLowerCase()
        .includes(needle)
    })
  ), [worldEntries, needle])

  return (
    <Drawer
      title={<span><BookOutlined /> 速查设定</span>}
      placement="right"
      width={420}
      open={open}
      onClose={onClose}
      extra={(
        <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void loadData()}>
          刷新
        </Button>
      )}
    >
      <Input
        allowClear
        prefix={<SearchOutlined />}
        placeholder="搜索大纲、角色或世界观关键词…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        style={{ marginBottom: 12 }}
      />
      <Tabs
        size="small"
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as 'outline' | 'characters' | 'world')}
        items={[
          { key: 'outline', label: `大纲 (${filteredOutlines.length})` },
          { key: 'characters', label: `角色 (${filteredCharacters.length})` },
          { key: 'world', label: `世界观 (${filteredWorld.length})` },
        ]}
      />
      {loading && loadedProjectId !== projectId ? (
        <div style={{ padding: 36, textAlign: 'center' }}><Spin /></div>
      ) : activeTab === 'outline' ? (
        filteredOutlines.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配大纲" />
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {filteredOutlines.map((node) => {
              const isCurrent = Boolean(activeOutlineNodeId && node.id === activeOutlineNodeId)
              const body = (node.summary || node.content || '').trim()
              return (
                <div
                  key={node.id}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    border: `1px solid ${isCurrent ? 'var(--ant-color-primary)' : 'var(--ant-color-border-secondary)'}`,
                    background: isCurrent ? 'var(--ant-color-primary-bg)' : 'var(--ant-color-bg-container)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: body ? 4 : 0 }}>
                    {node.node_type && <Tag style={{ marginInlineEnd: 0 }}>{NODE_TYPE_LABELS[node.node_type] || node.node_type}</Tag>}
                    {isCurrent && <Tag color="processing" style={{ marginInlineEnd: 0 }}>本章大纲</Tag>}
                    <Text strong>{node.title}</Text>
                  </div>
                  {body && (
                    <Paragraph type="secondary" ellipsis={{ rows: 4, expandable: true, symbol: '展开' }} style={{ marginBottom: 0, fontSize: 13 }}>
                      {body}
                    </Paragraph>
                  )}
                </div>
              )
            })}
          </div>
        )
      ) : activeTab === 'characters' ? (
        filteredCharacters.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配角色" />
        ) : (
          <div style={{ display: 'grid', gap: 10 }}>
            {filteredCharacters.map((char) => (
              <div
                key={char.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--ant-color-border-secondary)',
                  background: 'var(--ant-color-bg-container)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <Text strong>{char.name}</Text>
                  {char.role_type && <Tag color="blue">{ROLE_LABELS[char.role_type] || char.role_type}</Tag>}
                </div>
                {char.current_status && <Paragraph style={{ marginBottom: 4, fontSize: 13 }}><Text type="secondary">现状：</Text>{char.current_status}</Paragraph>}
                {char.personality && <Paragraph style={{ marginBottom: 4, fontSize: 13 }}><Text type="secondary">性格：</Text>{char.personality}</Paragraph>}
                {char.goals && <Paragraph style={{ marginBottom: 4, fontSize: 13 }}><Text type="secondary">目标：</Text>{char.goals}</Paragraph>}
                {char.background && (
                  <Paragraph type="secondary" ellipsis={{ rows: 3, expandable: true, symbol: '展开' }} style={{ marginBottom: 0, fontSize: 13 }}>
                    {char.background}
                  </Paragraph>
                )}
              </div>
            ))}
          </div>
        )
      ) : filteredWorld.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配世界观设定" />
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {filteredWorld.map((entry) => {
            const body = (entry.summary || entry.content || '').trim()
            return (
              <div
                key={entry.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: '1px solid var(--ant-color-border-secondary)',
                  background: 'var(--ant-color-bg-container)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: body ? 4 : 0 }}>
                  <Text strong>{entry.title}</Text>
                  {entry.dimension && <Tag>{entry.dimension}</Tag>}
                </div>
                {body && (
                  <Paragraph type="secondary" ellipsis={{ rows: 4, expandable: true, symbol: '展开' }} style={{ marginBottom: 0, fontSize: 13 }}>
                    {body}
                  </Paragraph>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Drawer>
  )
}
