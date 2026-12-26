import { useNavigate, useLocation } from 'react-router-dom'
import { Button, Space, Tooltip, Typography } from 'antd'
import { BookOutlined, HomeOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons'
import ThemeSwitcher from '../themes/ThemeSwitcher'
import { useGatewayRuntime } from './GatewayRuntimeContext'
import AppVersion from './AppVersion'
import PageNavigation from './PageNavigation'
import { confirmPageNavigation } from '../shared/pageNavigationGuard'

const { Text } = Typography

interface SystemNavProps {
  /** Highlight the current page */
  current?: 'dashboard' | 'assistant' | 'getting-started' | 'settings' | 'about' | 'recycle-bin'
}

/**
 * Compact system-level navigation bar:
 * Keeps only primary creation destinations (作品库 / AI 立项助手) and Settings.
 */
function SystemNav({ current }: SystemNavProps) {
  const routerNavigate = useNavigate()
  const navigate = (path: string) => confirmPageNavigation(() => routerNavigate(path))
  const location = useLocation()
  const { headless } = useGatewayRuntime()
  const active = current || (() => {
    if (location.pathname === '/dashboard' || location.pathname === '/') return 'dashboard'
    if (location.pathname === '/gui') return 'assistant'
    if (location.pathname === '/getting-started') return 'getting-started'
    if (location.pathname === '/settings') return 'settings'
    if (location.pathname === '/about') return 'about'
    if (location.pathname === '/recycle-bin') return 'recycle-bin'
    return ''
  })()

  const navItems = [
    { key: 'dashboard', label: '作品库', icon: <HomeOutlined />, path: '/dashboard' },
    { key: 'assistant', label: 'AI 立项助手', icon: <RobotOutlined />, path: '/gui' },
  ].filter((item) => !headless || item.key !== 'assistant')

  return (
    <nav className="system-nav" aria-label="系统导航">
      <button className="system-nav-brand" type="button" aria-label="返回作品库" onClick={() => navigate('/dashboard')}>
        <BookOutlined aria-hidden="true" />
        <Text strong>司命</Text>
        <AppVersion className="system-nav-version" />
      </button>
      <Space size={4} className="system-nav-links">
        {navItems.map((item) => (
          <Button
            key={item.key}
            type="text"
            icon={item.icon}
            className={active === item.key ? 'system-nav-link-active' : undefined}
            aria-label={item.label}
            aria-current={active === item.key ? 'page' : undefined}
            onClick={() => navigate(item.path)}
          >
            {item.label}
          </Button>
        ))}
      </Space>
      <div className="system-nav-tools">
        <PageNavigation />
        <span id="global-operation-nav-slot" className="global-operation-nav-slot" />
        <Tooltip title="系统设置（模型 / MCP / 数据）">
          <Button
            type="text"
            icon={<SettingOutlined />}
            className={active === 'settings' ? 'system-nav-tool-active' : undefined}
            aria-label="系统设置"
            aria-current={active === 'settings' ? 'page' : undefined}
            onClick={() => navigate('/settings')}
          >
            设置
          </Button>
        </Tooltip>
        <ThemeSwitcher />
      </div>
    </nav>
  )
}

export default SystemNav
