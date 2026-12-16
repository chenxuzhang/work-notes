import DefaultTheme from 'vitepress/theme'
import { onMounted, watch, nextTick } from 'vue'
import { useRoute } from 'vitepress'

export default {
  extends: DefaultTheme,
  setup() {
    const route = useRoute()

    const renderMermaid = async () => {
      if (typeof window === 'undefined') return
      const blocks = document.querySelectorAll('div.language-mermaid')
      if (!blocks.length) return

      if (!window.__mermaid) {
        const { default: mermaid } = await import(
          /* @vite-ignore */
          'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs'
        )
        const isDark = document.documentElement.classList.contains('dark')
        mermaid.initialize({
          startOnLoad: false,
          theme: isDark ? 'dark' : 'default'
        })
        window.__mermaid = mermaid
      }

      for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i]
        const codeEl = block.querySelector('pre code')
        if (!codeEl) continue
        const code = codeEl.textContent || ''
        try {
          const { svg } = await window.__mermaid.render(`mermaid-svg-${Date.now()}-${i}`, code)
          const wrapper = document.createElement('div')
          wrapper.className = 'mermaid-diagram'
          wrapper.style.cssText = 'display:flex;justify-content:center;margin:1.5rem 0;overflow-x:auto;'
          wrapper.innerHTML = svg
          block.replaceWith(wrapper)
        } catch (err) {
          console.error('Mermaid render error:', err)
        }
      }
    }

    onMounted(() => nextTick(renderMermaid))
    watch(() => route.path, () => nextTick(renderMermaid))
  }
}
