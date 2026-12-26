import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react'
import { ConfigProvider, theme as antdTheme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { THEMES, DEFAULT_THEME_KEY, getThemeByKey, type ThemeDefinition } from './definitions'

const STORAGE_KEY = 'siming-theme'
const LEGACY_STORAGE_KEY = 'moshu-theme'

interface ThemeContextValue {
  currentTheme: ThemeDefinition
  setTheme: (key: string) => void
  themes: ThemeDefinition[]
}

const ThemeContext = createContext<ThemeContextValue>({
  currentTheme: getThemeByKey(DEFAULT_THEME_KEY),
  setTheme: () => {},
  themes: THEMES,
})

export function useTheme() {
  return useContext(ThemeContext)
}

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeKey, setThemeKey] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || DEFAULT_THEME_KEY
    } catch {
      return DEFAULT_THEME_KEY
    }
  })

  const setTheme = useCallback((key: string) => {
    setThemeKey(key)
    try {
      localStorage.setItem(STORAGE_KEY, key)
    } catch {
      // ignore
    }
  }, [])

  const [reduceMotion, setReduceMotion] = useState(prefersReducedMotion)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const syncPreference = () => setReduceMotion(media.matches)

    syncPreference()
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', syncPreference)
      return () => media.removeEventListener('change', syncPreference)
    }

    // Older WebView2 builds only expose the legacy MediaQueryList listener API.
    media.addListener(syncPreference)
    return () => media.removeListener(syncPreference)
  }, [])

  const currentTheme = getThemeByKey(themeKey)

  // Let Ant Design disable its own motion through the supported token. Applying
  // a global 0.01ms CSS duration breaks popup placement in reduced-motion mode.
  const themeConfig = {
    ...currentTheme.config,
    cssVar: true,
    token: {
      ...currentTheme.config.token,
      motion: !reduceMotion,
    },
  }
  if (themeKey === 'yedu') {
    themeConfig.algorithm = antdTheme.darkAlgorithm
  }

  // Apply CSS variables to :root for CSS token usage
  useEffect(() => {
    const root = document.documentElement
    const isDark = themeKey === 'yedu'
    root.style.colorScheme = isDark ? 'dark' : 'light'
    root.dataset.theme = themeKey
    const token = currentTheme.config.token
    if (token) {
      const primary = token.colorPrimary || ''
      const entries: Record<string, string> = {
        '--ant-color-primary': primary,
        '--ant-color-primary-bg': isDark ? 'rgba(200, 149, 108, 0.16)' : 'rgba(139, 94, 60, 0.10)',
        '--ant-color-primary-border': isDark ? 'rgba(200, 149, 108, 0.42)' : 'rgba(139, 94, 60, 0.35)',
        '--ant-color-bg-text-hover': isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(44, 42, 39, 0.05)',
        '--ant-color-fill-quaternary': isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(44, 42, 39, 0.03)',
        '--ant-color-info': token.colorInfo || primary,
        '--ant-color-success': token.colorSuccess || '',
        '--ant-color-success-bg': token.colorSuccessBg || '',
        '--ant-color-success-border': token.colorSuccessBorder || '',
        '--ant-color-success-text': token.colorSuccessText || '',
        '--ant-color-warning': token.colorWarning || '',
        '--ant-color-error': token.colorError || '',
        '--ant-color-error-bg': token.colorErrorBg || '',
        '--ant-color-error-border': token.colorErrorBorder || '',
        '--ant-color-error-text': token.colorErrorText || '',
        '--ant-color-info-bg': token.colorInfoBg || '',
        '--ant-color-info-border': token.colorInfoBorder || '',
        '--ant-color-info-text': token.colorInfoText || '',
        '--ant-color-warning-bg': token.colorWarningBg || '',
        '--ant-color-warning-border': token.colorWarningBorder || '',
        '--ant-color-warning-text': token.colorWarningText || '',
        '--ant-color-bg-layout': token.colorBgLayout || '',
        '--ant-color-bg-container': token.colorBgContainer || '',
        '--ant-color-bg-elevated': token.colorBgElevated || '',
        '--ant-color-text': token.colorText || '',
        '--ant-color-text-secondary': token.colorTextSecondary || '',
        '--ant-color-text-tertiary': token.colorTextTertiary || '',
        '--ant-color-text-quaternary': token.colorTextQuaternary || '',
        '--ant-color-border': token.colorBorder || '',
        '--ant-color-border-secondary': token.colorBorderSecondary || '',
        '--siming-accent': currentTheme.accent,
        '--siming-grain-opacity': String(currentTheme.grainOpacity),
        '--moshu-accent': currentTheme.accent,
        '--moshu-grain-opacity': String(currentTheme.grainOpacity),
      }
      // Also set component-specific overrides from components config
      const comps = currentTheme.config.components
      if (comps?.Tabs) {
        entries['--ant-color-primary-hover'] = (comps.Tabs as any).itemHoverColor || primary
      }
      Object.entries(entries).forEach(([k, v]) => {
        if (v) root.style.setProperty(k, v)
      })
    }
  }, [currentTheme, themeKey])

  return (
    <ThemeContext.Provider value={{ currentTheme, setTheme, themes: THEMES }}>
      <ConfigProvider
        locale={zhCN}
        theme={themeConfig}
      >
        {children}
      </ConfigProvider>
    </ThemeContext.Provider>
  )
}
