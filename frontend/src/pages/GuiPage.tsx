/**
 * Desktop GUI shell — opened by the native exe window.
 * Keeps only 3 primary destinations: AI 立项助手, 作品库, and 系统设置.
 */
import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Button, Layout, Menu, Tooltip, Typography } from 'antd'
import {
  BookOutlined,
  HomeOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  RobotOutlined,
  SettingOutlined,
} from '@ant-design/icons'
import SettingsPage from './SettingsPage'
import GuiAssistantChat from '../components/GuiAssistantChat'
import TabCache from '../components/TabCache'
import ThemeSwitcher from '../themes/ThemeSwitcher'
import AppVersion from '../components/AppVersion'
import './GuiPage.css'
import PageNavigation from '../components/PageNavigation'
import { confirmPageNavigation } from '../shared/pageNavigationGuard'

const { Sider, Content } = Layout
const { Title } = Typography

type GuiTab = 'ai-chat' | 'settings'

const COMPACT_NAVIGATION_QUERY = '(max-width: 760px)'

function isCompactNavigation() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(COMPACT_NAVIGATION_QUERY).matches
}

const MENU_ITEMS = [
  { key: 'ai-chat', icon: <RobotOutlined />, label: 'AI 立项助手' },
  { key: 'dashboard', icon: <HomeOutlined />, label: '作品库' },
  { key: 'settings', icon: <SettingOutlined />, label: '系统设置' },
]

const TAB_RENDERERS: Record<GuiTab, () => JSX.Element> = {
  'ai-chat': () => <GuiAssistantChat />,
  settings: () => <SettingsPage embedded />,
}

function GuiPage() {
  const routerNavigate = useNavigate()
  const navigate = (path: string) => confirmPageNavigation(() => routerNavigate(path))
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab')
  const activeTab: GuiTab = requestedTab === 'settings' ? 'settings' : 'ai-chat'
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [compactNavigation, setCompactNavigation] = useState(isCompactNavigation)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined

    const mediaQuery = window.matchMedia(COMPACT_NAVIGATION_QUERY)
    const handleChange = (event: MediaQueryListEvent) => setCompactNavigation(event.matches)
    setCompactNavigation(mediaQuery.matches)

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange)
      return () => mediaQuery.removeEventListener('change', handleChange)
    }

    mediaQuery.addListener(handleChange)
    return () => mediaQuery.removeListener(handleChange)
  }, [])

  const navigationCollapsed = sidebarCollapsed || compactNavigation

  return (
    <Layout className="gui-page-shell">
      <Sider
        width={184}
        collapsedWidth={56}
        collapsible
        collapsed={navigationCollapsed}
        onCollapse={setSidebarCollapsed}
        trigger={null}
        theme="light"
        className="gui-page-sider"
      >
        <div className={`gui-page-brand${navigationCollapsed ? ' gui-page-brand-collapsed' : ''}`}>
          {(!navigationCollapsed || compactNavigation) && <BookOutlined />}
          {!navigationCollapsed && (
            <div>
              <Title level={5}>司命</Title>
              <span><AppVersion className="gui-page-version" /></span>
            </div>
          )}
          {!compactNavigation && (
            <Tooltip title={sidebarCollapsed ? '展开导航' : '收起导航'} placement="right">
              <Button
                type="text"
                size="small"
                icon={sidebarCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                aria-label={sidebarCollapsed ? '展开导航' : '收起导航'}
                onClick={() => setSidebarCollapsed((value) => !value)}
              />
            </Tooltip>
          )}
        </div>

        <div className="gui-page-navigation"><PageNavigation iconOnly={navigationCollapsed} /></div>

        <Menu
          mode="inline"
          selectedKeys={[activeTab]}
          onClick={({ key }) => {
            if (key === 'dashboard') {
              navigate('/dashboard')
              return
            }
            confirmPageNavigation(() => {
              const next = new URLSearchParams(searchParams)
              if (key === 'ai-chat') next.delete('tab')
              else next.set('tab', key)
              setSearchParams(next)
            })
          }}
          items={MENU_ITEMS}
          inlineCollapsed={navigationCollapsed}
          className="gui-page-menu"
        />

        <div className="gui-page-footer">
          <span id="global-operation-nav-slot" className="global-operation-nav-slot" />
          <ThemeSwitcher iconOnly={navigationCollapsed} />
        </div>
      </Sider>

      <Content className="gui-page-content">
        <TabCache activeKey={activeTab} tabs={TAB_RENDERERS} />
      </Content>
    </Layout>
  )
}

export default GuiPage
