import { verify } from './web-build.mjs';

const [, , web, exchange] = process.argv;
try {
  const { files, scripts } = await verify({ web, exchange });
  if (web) console.log(JSON.stringify({ files, exchange: scripts.exchange.sha256 }));
  else for (const { output, bytes, inputs } of Object.values(scripts)) {
    console.log(`${output} · ${bytes} bytes · ${inputs.length} inputs`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
