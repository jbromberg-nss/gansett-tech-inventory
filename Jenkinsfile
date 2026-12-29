// CI for ’Gansett Tech Inventory. Runs the plain-node test suite (no npm packages,
// no network, no real data). It never deploys: pushing to the real Google copy is a
// separate step with a login that stays on the git box (docs/changing-the-live-app-without-real-data.html).
// The Jenkins agent needs Node 20 or newer on its PATH (or add a NodeJS tool here).
pipeline {
  agent any
  options { timeout(time: 15, unit: 'MINUTES'); disableConcurrentBuilds() }
  stages {
    stage('Tests') {
      steps { sh 'node --version && node app/test/run.js' }
    }
  }
}
