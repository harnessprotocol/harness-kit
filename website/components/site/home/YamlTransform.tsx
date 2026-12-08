/** One harness.yaml on the left, the native files it is written into on the right. */
export function YamlTransform() {
  return (
    <section className="home-xform" aria-label="One harness.yaml becomes each tool's own files">
      <pre className="home-yaml">
        <span className="c"># ~/.harness/harness.yaml</span>
        {'\n'}
        <span className="k">mcp-servers</span>:{'\n'}
        {'  '}
        <span className="k">github</span>:{'\n'}
        {'    '}
        <span className="k">transport</span>: stdio{'\n'}
        {'    '}
        <span className="k">command</span>: docker{'\n'}
        {'    '}
        <span className="k">args</span>: [&quot;run&quot;, &quot;-i&quot;, &quot;--rm&quot;, …]{'\n'}
        <span className="k">env</span>:{'\n'}
        {'  '}- <span className="k">name</span>: GITHUB_PERSONAL_ACCESS_TOKEN
      </pre>
      <div className="home-arrow" aria-hidden="true">→</div>
      <div className="home-files">
        <div className="home-file"><small>Claude Code · ~/.claude.json</small>{'"mcpServers": { "github": { … "${GITHUB_PERSONAL_ACCESS_TOKEN}" } }'}</div>
        <div className="home-file"><small>Codex · ~/.codex/config.toml</small>{'[mcp_servers.github]  command = "docker"  …'}</div>
        <div className="home-file"><small>Cursor · ~/.cursor/mcp.json</small>{'"github": { … "${env:GITHUB_PERSONAL_ACCESS_TOKEN}" }'}</div>
      </div>
    </section>
  );
}
