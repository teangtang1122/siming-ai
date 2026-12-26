import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Layout, Menu, Spin, Tabs, Tooltip } from 'antd'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useProject } from '../features/projects'
import {
  BookOutlined,
  BranchesOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  HomeOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  RobotOutlined,
  SettingOutlined,
  TeamOutlined,
  ToolOutlined,
} from '@ant-design/icons'
import AiSidePanel from '../components/AiSidePanel'
import TabCache from '../components/TabCache'
import WorkspaceAssistantChat from '../components/WorkspaceAssistantChat'
import { AiPanelProvider, useAiPanelContext } from '../contexts/AiPanelContext'
import { useModelOptions } from '../hooks/useModelOptions'
import { usePanelResize } from '../hooks/usePanelResize'
import ThemeSwitcher from '../themes/ThemeSwitcher'
import { QueryStateNotice } from '../shared/ui/runtime'
import { CatalogingRefreshBridge } from '../features/cataloging/CatalogingRefreshBridge'
import './ProjectWorkspace.css'
import PageNavigation from '../components/PageNavigation'
import {
  PROJECT_HUBS,
  PROJECT_PAGES,
  type ProjectHubKey,
  type ProjectPageKey,
} from '../shared/navigation'
import { confirmPageNavigation } from '../shared/pageNavigationGuard'

const { Sider, Content } = Layout

const WorldbuildingPage = lazy(() => import('./WorldbuildingPage'))
const CharactersPage = lazy(() => import('./CharactersPage'))
const OutlinePage = lazy(() => import('./OutlinePage'))
const WriterPage = lazy(() => import('./WriterPage'))
const StatsPage = lazy(() => import('./StatsPage'))
const ExportPage = lazy(() => import('./ExportPage'))
const DeconstructPage = lazy(() => import('./DeconstructPage'))
const VisualizationPage = lazy(() => import('./VisualizationPage'))
const ImportPage = lazy(() => import('./ImportPage'))
const CatalogingPage = lazy(() => import('./CatalogingPage'))
const SkillsPage = lazy(() => import('./SkillsPage'))
const PromptPacksPage = lazy(() => import('./PromptPacksPage'))
const ScheduledTasksPage = lazy(() => import('./ScheduledTasksPage').then((module) => ({ default: module.ScheduledTasksPage })))
const NarrativeGovernancePage = lazy(() => import('./NarrativeGovernancePage'))
const ContextGovernancePage = lazy(() => import('./ContextGovernancePage'))
const CreationBriefPage = lazy(() => import('./CreationBriefPage'))

type MenuKey = ProjectPageKey

const PAGE_BY_KEY = Object.fromEntries(
  PROJECT_PAGES.map((page) => [page.key, page]),
) as Record<MenuKey, typeof PROJECT_PAGES[number]>

const PAGES_BY_HUB = Object.fromEntries(
  PROJECT_HUBS.map((hub) => [
    hub.key,
    PROJECT_PAGES.filter((page) => page.hub === hub.key),
  ]),
) as Record<ProjectHubKey, Array<typeof PROJECT_PAGES[number]>>

const HUB_ICONS: Record<ProjectHubKey, JSX.Element> = {
  writer: <BookOutlined />,
  outline: <BranchesOutlined />,
  lore: <TeamOutlined />,
  archive: <DatabaseOutlined />,
  toolbox: <ToolOutlined />,
}

const menuItems = PROJECT_HUBS.map((hub) => ({
  key: hub.key,
  icon: HUB_ICONS[hub.key],
  label: hub.label,
}))

function AiPanelColumn({ aiCollapsed, setAiCollapsed }: { aiCollapsed: boolean; setAiCollapsed: (v: boolean) => void }) {
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const {
    modelOptions,
    defaultModel,
    loading: modelsLoading,
    setTaskModel,
  } = useModelOptions('assistant')
  const { width: aiWidth, onDragHandleMouseDown: onAiResize, dragging: aiDragging } = usePanelResize({
    initialWidth: Math.min(560, Math.max(280, window.innerWidth * 0.24)),
  })
  const { selectedText, selectedTextChapterId, triggerRefresh } = useAiPanelContext()
  // Keep chat mounted once opened to avoid re-fetching on toggle
  const [hasBeenOpened, setHasBeenOpened] = useState(!aiCollapsed)

  useEffect(() => {
    if (!aiCollapsed) setHasBeenOpened(true)
  }, [aiCollapsed])

  return (
    <AiSidePanel
      collapsed={aiCollapsed}
      onToggle={() => setAiCollapsed(true)}
      width={aiWidth}
      onResizeHandle={onAiResize}
      dragging={aiDragging}
    >
      {hasBeenOpened && (
        <WorkspaceAssistantChat
          projectId={projectId!}
          selectedText={selectedText}
          selectedTextChapterId={selectedTextChapterId}
          defaultModel={defaultModel}
          modelOptions={modelOptions}
          modelsLoading={modelsLoading}
          onTaskModelChange={setTaskModel}
          onManageModels={() => confirmPageNavigation(() => navigate('/settings'))}
          onApplied={triggerRefresh}
        />
      )}
    </AiSidePanel>
  )
}

function usePersistedState(key: string, defaultValue: boolean): [boolean, (v: boolean | ((prev: boolean) => boolean)) => void] {
  const [state, setState] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(`siming_${key}`) ?? localStorage.getItem(`moshu_${key}`)
      return stored !== null ? stored === 'true' : defaultValue
    } catch { return defaultValue }
  })
  const setPersisted = useCallback((v: boolean | ((prev: boolean) => boolean)) => {
    setState(prev => {
      const next = typeof v === 'function' ? v(prev) : v
      try {
        localStorage.setItem(`siming_${key}`, String(next))
        localStorage.removeItem(`moshu_${key}`)
      } catch {}
      return next
    })
  }, [key])
  return [state, setPersisted]
}

function ProjectWorkspace() {
  const { projectId } = useParams<{ projectId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedState('sidebar_collapsed', false)
  const [aiCollapsed, setAiCollapsed] = usePersistedState('ai_panel_collapsed', true)
  const routerNavigate = useNavigate()
  const navigate = (path: string) => confirmPageNavigation(() => routerNavigate(path))
  const projectQuery = useProject(projectId)
  const requestedView = searchParams.get('view') as MenuKey | null
  const activeKey: MenuKey = requestedView && requestedView in PAGE_BY_KEY ? requestedView : 'writer'
  const activePage = PAGE_BY_KEY[activeKey]
  const activeHub: ProjectHubKey = activePage.hub
  const hubPages = PAGES_BY_HUB[activeHub]
  const lastViewByHubRef = useRef<Partial<Record<ProjectHubKey, MenuKey>>>({})
  lastViewByHubRef.current[activeHub] = activeKey

  useEffect(() => {
    if (searchParams.get('assistant') !== 'open') return
    setAiCollapsed(false)
    const next = new URLSearchParams(searchParams)
    next.delete('assistant')
    setSearchParams(next, { replace: true })
  }, [searchParams, setAiCollapsed, setSearchParams])

  const selectView = useCallback((view: MenuKey) => {
    if (view === activeKey) return
    confirmPageNavigation(() => {
      const next = new URLSearchParams(searchParams)
      if (view === 'writer') next.delete('view')
      else next.set('view', view)
      setSearchParams(next, { replace: false })
    })
  }, [activeKey, searchParams, setSearchParams])

  const selectHub = useCallback((hubKey: ProjectHubKey) => {
    const pages = PAGES_BY_HUB[hubKey]
    const target = lastViewByHubRef.current[hubKey] || pages[0]?.key || 'writer'
    selectView(target)
  }, [selectView])

  useEffect(() => {
    const collapseForCompactWorkspace = () => {
      if (window.innerWidth <= 1280) setSidebarCollapsed(true)
    }
    collapseForCompactWorkspace()
    window.addEventListener('resize', collapseForCompactWorkspace)
    return () => window.removeEventListener('resize', collapseForCompactWorkspace)
  }, [setSidebarCollapsed])

  const projectTitle = projectQuery.data?.title || ''

  /** Tab renderers — wrapped in closures for TabCache lazy evaluation */
  const tabRenderers = projectId
    ? {
        creation: () => <CreationBriefPage projectId={projectId} />,
        context: () => <ContextGovernancePage projectId={projectId} />,
        writer: () => (
          <WriterPage
            projectId={projectId}
            focusChapterId={searchParams.get('chapter') || undefined}
            sourceLocatorKey={searchParams.get('locate') || undefined}
          />
        ),
        outline: () => <OutlinePage projectId={projectId} />,
        characters: () => <CharactersPage projectId={projectId} />,
        world: () => <WorldbuildingPage projectId={projectId} />,
        stats: () => <StatsPage projectId={projectId} />,
        deconstruct: () => <DeconstructPage projectId={projectId} />,
        cataloging: () => <CatalogingPage projectId={projectId} focusJobId={searchParams.get('job') || undefined} active={activeKey === 'cataloging'} />,
        visualization: () => <VisualizationPage projectId={projectId} />,
        governance: () => <NarrativeGovernancePage projectId={projectId} />,
        skills: () => <SkillsPage projectId={projectId} />,
        prompts: () => <PromptPacksPage projectId={projectId} />,
        scheduler: () => <ScheduledTasksPage projectId={projectId} />,
        import: () => <ImportPage projectId={projectId} />,
        export: () => <ExportPage projectId={projectId} />,
      }
    : null

  return (
    <AiPanelProvider>
      {projectId && <CatalogingRefreshBridge projectId={projectId} />}
      <Layout className="project-workspace">
        <Sider
          width={184}
          collapsedWidth={58}
          collapsible
          collapsed={sidebarCollapsed}
          onCollapse={setSidebarCollapsed}
          trigger={null}
          theme="light"
          className="project-workspace-sider"
        >
          <div className="project-workspace-brand">
            {!sidebarCollapsed && (
              <span title={projectTitle}>
                {projectTitle || (projectId ? projectId.slice(0, 8) + '...' : '')}
              </span>
            )}
            <Button
              type="text"
              icon={sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setSidebarCollapsed((value) => !value)}
              aria-label={sidebarCollapsed ? '展开项目导航' : '收起项目导航'}
            />
          </div>
          <Menu
            mode="inline"
            inlineCollapsed={sidebarCollapsed}
            selectedKeys={[activeHub]}
            onClick={({ key }) => {
              if (key in PAGES_BY_HUB) selectHub(key as ProjectHubKey)
            }}
            items={menuItems}
            className="project-workspace-menu"
          />
          <div className="project-workspace-footer">
            <Tooltip title="恢复 7 日内删除的数据" placement="right">
              <Button type="text" icon={<DeleteOutlined />} aria-label="回收站" onClick={() => navigate(`/recycle-bin?project=${encodeURIComponent(projectId || '')}`)}>
                {!sidebarCollapsed && '回收站'}
              </Button>
            </Tooltip>
          </div>
        </Sider>
        <div className="project-workspace-column">
          <header className="project-workspace-header">
            <nav className="project-workspace-breadcrumb" aria-label="项目位置">
              <Button
                type="link"
                icon={<HomeOutlined />}
                className="project-workspace-home"
                onClick={() => navigate('/dashboard')}
              >
                作品库
              </Button>
              <span className="project-workspace-separator" aria-hidden="true">/</span>
              <Button
                type="link"
                onClick={() => selectView('writer')}
                className="project-workspace-title"
              >
                {projectTitle || '未命名作品'}
              </Button>
              <span className="project-workspace-separator" aria-hidden="true">/</span>
              <span className="project-workspace-view-title">{activePage.title}</span>
            </nav>
            <div className="project-workspace-actions">
              <PageNavigation />
              <span id="global-operation-nav-slot" className="global-operation-nav-slot" />
              <Tooltip title="系统设置">
                <Button
                  type="text"
                  size="small"
                  icon={<SettingOutlined />}
                  aria-label="系统设置"
                  onClick={() => navigate('/settings')}
                />
              </Tooltip>
              <ThemeSwitcher />
              <Tooltip title={aiCollapsed ? '展开项目助手' : '收起项目助手'}>
                <Button
                  type={aiCollapsed ? 'default' : 'primary'}
                  size="small"
                  icon={<RobotOutlined />}
                  onClick={() => setAiCollapsed(!aiCollapsed)}
                  aria-expanded={!aiCollapsed}
                  aria-label={aiCollapsed ? '展开项目助手' : '收起项目助手'}
                >
                  项目助手
                </Button>
              </Tooltip>
            </div>
          </header>
          {hubPages.length > 1 && (
            <div className="project-workspace-subtabs">
              <Tabs
                size="small"
                activeKey={activeKey}
                onChange={(key) => selectView(key as MenuKey)}
                items={hubPages.map((page) => ({
                  key: page.key,
                  label: page.label,
                }))}
              />
            </div>
          )}
          <div className="project-workspace-main">
            <Content className="project-workspace-content">
              {projectQuery.isError && (
                <QueryStateNotice
                  error={projectQuery.error}
                  title="作品信息暂时无法读取"
                  onRetry={() => { void projectQuery.refetch() }}
                />
              )}
              {tabRenderers && (
                <Suspense fallback={<div className="project-workspace-loading" role="status"><Spin /><span>正在打开{activePage.title}...</span></div>}>
                  <TabCache activeKey={activeKey} tabs={tabRenderers} />
                </Suspense>
              )}
            </Content>
            <AiPanelColumn aiCollapsed={aiCollapsed} setAiCollapsed={setAiCollapsed} />
          </div>
        </div>
      </Layout>
    </AiPanelProvider>
  )
}

export default ProjectWorkspace
