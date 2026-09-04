const fs = require('fs');
const content = fs.readFileSync('src/cli.ts', 'utf8');

const target = "    default:\r\n      return `Unknown tool type: ${type}`;";

const replacement = `    default: {
      return await runWithTimeout(async () => {
        const { runTool, getTool } = await import('./tools/registry.js');
        const { classifyToolRisk } = await import('./tools/approval.js');
        const tool = getTool(type);
        if (!tool) return \`Unknown tool type: \${type}\`;

        const risk = classifyToolRisk(tool);
        let approved = yolo;

        if (!approved && risk !== 'safe') {
          console.log(\`\\n  TOOL PROPOSED: \${type}\`);
          console.log(pc.dim(\`  Params: \${JSON.stringify(params)}\`));
          approved = await confirm({ message: \`Allow tool execution (\${risk})?\`, default: true });
          if (!approved) return \`Tool execution rejected by user: \${type}\`;
        }

        const spinner = new Spinner();
        spinner.start(\`RUN \${type}\`);
        try {
          const result = await runTool(type, params, { cwd: projectRoot, source: 'cli', approved: true });
          if (result.ok) {
            spinner.succeed(\`OK   \${type} completed\`);
          } else {
            spinner.fail(\`ERR  \${type} failed\`);
          }
          return result.summary + (result.output ? \`\\nOutput: \${JSON.stringify(result.output)}\` : '');
        } catch (e) {
          spinner.fail(\`ERR  \${type} crashed\`);
          return \`Tool \${type} crashed: \${e.message}\`;
        }
      }, \`tool \${type}\`, 45000);
    }`;

if (content.includes(target)) {
  fs.writeFileSync('src/cli.ts', content.replace(target, replacement));
  console.log("Success");
} else {
  console.log("Target not found");
}
