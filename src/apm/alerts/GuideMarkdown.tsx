/** An investigation guide (free Markdown) rendered with Grafana's renderer, sanitised. */
import React from 'react';
import { renderMarkdown, textUtil } from '@grafana/data';

export function GuideMarkdown({ text }: { text: string }) {
  return <div dangerouslySetInnerHTML={{ __html: textUtil.sanitize(renderMarkdown(text)) }} />;
}
