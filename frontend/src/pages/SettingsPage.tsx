import { Suspense, lazy } from 'react'
import { Spin } from 'antd'
import './SettingsPage.css'
import SettingsPageContent from '../features/settings/SettingsPageContent'

const ModelCenterPage = lazy(() => import('./ModelCenterPage'))
const ExternalAgentPage = lazy(() => import('./ExternalAgentPage'))
const TerminalPage = lazy(() => import('./TerminalPage'))

interface SettingsPageProps {
  embedded?: boolean
}

function SlotFallback() {
  return (
    <div style={{ padding: 32, textAlign: 'center' }}>
      <Spin />
    </div>
  )
}

export default function SettingsPage({ embedded = false }: SettingsPageProps = {}) {
  return (
    <SettingsPageContent
      embedded={embedded}
      localModelsSlot={(
        <Suspense fallback={<SlotFallback />}>
          <ModelCenterPage embedded />
        </Suspense>
      )}
      externalMcpSlot={(
        <Suspense fallback={<SlotFallback />}>
          <ExternalAgentPage embedded />
        </Suspense>
      )}
      terminalSlot={(
        <Suspense fallback={<SlotFallback />}>
          <TerminalPage />
        </Suspense>
      )}
    />
  )
}
