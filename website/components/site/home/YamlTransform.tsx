'use client';
import { useState } from 'react';

// Shapes match what `harness-kit compile` writes. Only tools whose MCP file compile writes belong here.
const OUTPUTS = [
  {
    tool: 'Claude Code, Copilot',
    file: '.mcp.json',
    body: `"mcpServers": {
  "github": {
    "type": "stdio",
    "command": "docker",
    "args": ["run", "-i", "--rm", …],
    "env": {
      "GITHUB_TOKEN": "\${GITHUB_TOKEN}"
    }
  }
}`,
  },
  {
    tool: 'Grok Build',
    file: '.cursor/mcp.json',
    body: `"mcpServers": {
  "github": {
    "type": "stdio",
    "command": "docker",
    "args": ["run", "-i", "--rm", …],
    "env": {
      "GITHUB_TOKEN": "\${env:GITHUB_TOKEN}"
    }
  }
}`,
  },
  {
    tool: 'OpenCode',
    file: 'opencode.json',
    body: `"mcp": {
  "servers": {
    "github": {
      "type": "local",
      "command": ["docker", "run", "-i", "--rm", …],
      "environment": {
        "GITHUB_TOKEN": "{env:GITHUB_TOKEN}"
      }
    }
  }
}`,
  },
];

/** One harness.yaml beside the file each tool gets. */
export function YamlTransform() {
  const [active, setActive] = useState(0);
  const out = OUTPUTS[active];
  return (
    <section className="home-sec">
      <h2>
        One file in. <span>Every tool&apos;s own format out.</span>
      </h2>
      <div className="home-file">
        <div className="home-pane">
          <div className="home-pane-head">harness.yaml</div>
          <pre>
            <span className="k">mcp-servers</span>:{'\n'}
            {'  '}<span className="k">github</span>:{'\n'}
            {'    '}<span className="k">transport</span>: stdio{'\n'}
            {'    '}<span className="k">command</span>: docker{'\n'}
            {'    '}<span className="k">args</span>: [&quot;run&quot;, &quot;-i&quot;, &quot;--rm&quot;, …]{'\n'}
            {'    '}<span className="k">env</span>:{'\n'}
            {'      '}<span className="k">GITHUB_TOKEN</span>: &quot;{'${GITHUB_TOKEN}'}&quot;
          </pre>
        </div>
        <div className="home-pane">
          <div className="home-pane-head" role="group" aria-label="Output for">
            {OUTPUTS.map((o, i) => (
              <button key={o.tool} type="button" aria-pressed={i === active} onClick={() => setActive(i)}>
                {o.tool}
              </button>
            ))}
          </div>
          <pre>
            <span className="c"># {out.file}</span>
            {'\n'}
            {out.body}
          </pre>
        </div>
      </div>
    </section>
  );
}
