import React from 'react'
import './SimpleMarkdown.css'

interface SimpleMarkdownProps {
  content: string
  className?: string
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let tokenIndex = 0

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const raw = match[0]
    const key = `${keyPrefix}-${tokenIndex++}`
    if (raw.startsWith('`') && raw.endsWith('`')) {
      nodes.push(<code className="siming-md-inline-code" key={key}>{raw.slice(1, -1)}</code>)
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      nodes.push(<strong key={key}>{raw.slice(2, -2)}</strong>)
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      nodes.push(<em key={key}>{raw.slice(1, -1)}</em>)
    } else {
      nodes.push(raw)
    }
    lastIndex = pattern.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

export function SimpleMarkdown({ content, className }: SimpleMarkdownProps) {
  if (!content) return null

  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const blocks: React.ReactNode[] = []
  let i = 0
  let blockKey = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        <pre className="siming-md-code" key={`b-${blockKey++}`} data-lang={lang || undefined}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr className="siming-md-hr" key={`b-${blockKey++}`} />)
      i += 1
      continue
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1].length
      const headingText = headingMatch[2]
      const key = `b-${blockKey++}`
      const children = renderInline(headingText, key)
      if (level === 1) blocks.push(<h3 className="siming-md-h1" key={key}>{children}</h3>)
      else if (level === 2) blocks.push(<h4 className="siming-md-h2" key={key}>{children}</h4>)
      else blocks.push(<h5 className="siming-md-h3" key={key}>{children}</h5>)
      i += 1
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i += 1
      }
      const key = `b-${blockKey++}`
      blocks.push(
        <blockquote className="siming-md-quote" key={key}>
          {quoteLines.map((ql, idx) => (
            <React.Fragment key={`${key}-q-${idx}`}>
              {idx > 0 && <br />}
              {renderInline(ql, `${key}-q-${idx}`)}
            </React.Fragment>
          ))}
        </blockquote>,
      )
      continue
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ''))
        i += 1
      }
      const key = `b-${blockKey++}`
      blocks.push(
        <ul className="siming-md-list" key={key}>
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>{renderInline(item, `${key}-li-${idx}`)}</li>
          ))}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''))
        i += 1
      }
      const key = `b-${blockKey++}`
      blocks.push(
        <ol className="siming-md-list" key={key}>
          {items.map((item, idx) => (
            <li key={`${key}-li-${idx}`}>{renderInline(item, `${key}-li-${idx}`)}</li>
          ))}
        </ol>,
      )
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !lines[i].trim().startsWith('```')
      && !/^(#{1,4})\s+/.test(lines[i].trim())
      && !lines[i].trim().startsWith('>')
      && !/^[-*+]\s+/.test(lines[i].trim())
      && !/^\d+\.\s+/.test(lines[i].trim())
      && !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    const key = `b-${blockKey++}`
    blocks.push(
      <p className="siming-md-p" key={key}>
        {paraLines.map((pl, idx) => (
          <React.Fragment key={`${key}-p-${idx}`}>
            {idx > 0 && <br />}
            {renderInline(pl, `${key}-p-${idx}`)}
          </React.Fragment>
        ))}
      </p>,
    )
  }

  return <div className={`siming-md${className ? ` ${className}` : ''}`}>{blocks}</div>
}
