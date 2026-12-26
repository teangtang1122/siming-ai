import { useEffect } from 'react'
import { Button, Typography } from 'antd'
import { MenuFoldOutlined, RobotOutlined } from '@ant-design/icons'
import './AiSidePanel.css'

const { Title } = Typography

interface AiSidePanelProps {
  collapsed: boolean
  onToggle: () => void
  width: number
  onResizeHandle: (e: React.MouseEvent) => void
  dragging: boolean
  children: React.ReactNode
}

function AiSidePanel({ collapsed, onToggle, width, onResizeHandle, dragging, children }: AiSidePanelProps) {
  useEffect(() => {
    if (collapsed) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Only close on Escape when acting as a narrow-screen overlay drawer
      // and no Ant Design modal/drawer/dropdown is open above it.
      if (window.innerWidth >= 1280) return
      if (document.querySelector('.ant-modal-wrap, .ant-drawer-open, .ant-select-dropdown:not(.ant-select-dropdown-hidden)')) {
        return
      }
      onToggle()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [collapsed, onToggle])

  return (
    <>
      {!collapsed && <div className="ai-side-scrim" aria-hidden="true" onClick={onToggle} />}
      <aside
        className={`ai-side-panel${collapsed ? ' ai-side-panel-collapsed' : ''}${dragging ? ' ai-side-panel-dragging' : ''}`}
        style={{ width: collapsed ? 0 : width }}
        aria-label="项目助手"
        aria-hidden={collapsed || undefined}
      >
        <div
          className="ai-side-panel-inner"
          style={{ width, display: collapsed ? 'none' : undefined }}
        >
          <div className="ai-side-resize-handle" onMouseDown={onResizeHandle} />
          <div className="ai-side-head">
            <Title level={5} style={{ margin: 0 }}>
              <RobotOutlined /> 项目助手
            </Title>
            <Button type="text" size="small" icon={<MenuFoldOutlined />} aria-label="关闭项目助手面板" onClick={onToggle} />
          </div>
          <div className="ai-side-body">
            {children}
          </div>
        </div>
      </aside>
    </>
  )
}

export default AiSidePanel
