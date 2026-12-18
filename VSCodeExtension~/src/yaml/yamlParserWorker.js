const { parentPort, workerData } = require('worker_threads');
const { parseUnityYamlFile } = require('./yamlParser');

if (parentPort && workerData && Array.isArray(workerData.files)) {
  const results = [];
  for (const fsPath of workerData.files) {
    const parsed = parseUnityYamlFile(fsPath);
    if (parsed) {
      results.push(parsed);
    }
  }
  parentPort.postMessage({ results });
}
