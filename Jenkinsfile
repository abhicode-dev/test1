// Jenkins declarative pipeline for Banking AI Test Lab (Express + MySQL2, React/Vite, Qdrant, pytest).
//
// Agent: a Windows node labelled 'windows' with Node.js 20+, Python 3.11+, the MySQL client (mysql.exe)
// on PATH and network access to a TEST MySQL server. No Docker is required.
//
// Jenkins credentials to create (Manage Jenkins > Credentials). Nothing secret lives in this file:
//   banking-mysql          Username with password  test MySQL user + password
//   banking-mcp-token      Secret text             MCP_HTTP_AUTH_TOKEN for external MCP clients (pytest)
//   banking-anthropic-key  Secret text             ANTHROPIC_API_KEY (used only when RUN_LIVE_LLM is ticked)
//
// server/.env is NOT needed on the agent: dotenv never overrides variables that are already set,
// so the values exported below take effect for the server and every test suite.

pipeline {
    agent { label 'windows' }

    options {
        timestamps()
        timeout(time: 60, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '20'))
        disableConcurrentBuilds()   // tests share one MySQL database and fixed ports
    }

    parameters {
        string(name: 'MYSQL_HOST', defaultValue: 'localhost', description: 'Test MySQL host')
        string(name: 'MYSQL_PORT', defaultValue: '3306', description: 'Test MySQL port')
        string(name: 'MYSQL_DATABASE', defaultValue: 'banking_ai_test_lab', description: 'Must match the database created by server/sql/schema.sql')
        booleanParam(name: 'RESET_SCHEMA', defaultValue: true, description: 'Apply schema.sql, seed and MCP migration before testing')
        booleanParam(name: 'START_QDRANT', defaultValue: false, description: 'Start vector-db/qdrant/qdrant.exe for the RAG suites (otherwise they skip)')
        booleanParam(name: 'RUN_LIVE_LLM', defaultValue: false, description: 'Run DeepEval / Claude-judge tests (calls the Anthropic API, costs money)')
        booleanParam(name: 'RUN_SLOW', defaultValue: false, description: 'Include pytest tests marked slow')
    }

    environment {
        PORT                    = '3001'
        BANKING_API_URL         = 'http://127.0.0.1:3001'
        MYSQL_HOST              = "${params.MYSQL_HOST}"
        MYSQL_PORT              = "${params.MYSQL_PORT}"
        MYSQL_DATABASE          = "${params.MYSQL_DATABASE}"
        MCP_HTTP_AUTH_PRINCIPAL = 'banking_agent'
        MCP_FIXTURE_PORT        = '3101'
        QDRANT_URL              = 'http://127.0.0.1:6333'
        EMBEDDING_PROVIDER      = 'local'
        RAG_STRATEGY            = 'hybrid'
        RUN_LIVE_LLM            = "${params.RUN_LIVE_LLM ? '1' : '0'}"
        MCP_PYTEST_NO_REPORT    = '1'     // don't post CI runs into the app's Execution History
        DEEPEVAL_TELEMETRY_OPT_OUT = 'YES'
        PYTHONUTF8              = '1'
        REPORTS                 = "${WORKSPACE}\\reports"
        // Let background processes outlive the step that started them; they are stopped in post.
        JENKINS_NODE_COOKIE     = 'dontKillMe'
    }

    stages {
        stage('Checkout') {
            steps {
                checkout scm
                bat 'if not exist reports mkdir reports'
                bat 'node --version && npm --version && python --version'
            }
        }

        stage('Install') {
            parallel {
                stage('Server deps') {
                    steps { dir('server') { bat 'npm ci --no-audit --no-fund' } }
                }
                stage('Frontend deps') {
                    steps { dir('frontend') { bat 'npm ci --no-audit --no-fund' } }
                }
                stage('Python deps') {
                    steps {
                        dir('qa-tests') {
                            bat '''
                                python -m venv .venv
                                .venv\\Scripts\\python -m pip install --upgrade pip
                                .venv\\Scripts\\python -m pip install -r requirements.txt
                            '''
                        }
                    }
                }
            }
        }

        stage('Build & unit tests') {
            parallel {
                stage('Server unit tests (no DB)') {
                    steps {
                        dir('server') {
                            bat 'node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination="%REPORTS%\\node-unit.xml" test/treatment.test.js test/mcp/units.test.js'
                        }
                    }
                }
                stage('Frontend build') {
                    steps { dir('frontend') { bat 'npm run build' } }
                }
            }
        }

        stage('Prepare test database') {
            when { expression { params.RESET_SCHEMA } }
            steps {
                withCredentials([usernamePassword(credentialsId: 'banking-mysql',
                                                  usernameVariable: 'MYSQL_USER', passwordVariable: 'MYSQL_PASSWORD')]) {
                    // MYSQL_PWD keeps the password off the command line and out of the console log.
                    bat '''
                        set MYSQL_PWD=%MYSQL_PASSWORD%
                        mysql -h %MYSQL_HOST% -P %MYSQL_PORT% -u %MYSQL_USER% < server\\sql\\schema.sql
                    '''
                    dir('server') {
                        bat 'npm run seed'
                        bat 'npm run migrate:mcp'
                    }
                }
            }
        }

        stage('Start Qdrant') {
            when { expression { params.START_QDRANT } }
            steps {
                powershell '''
                    if (-not (Test-Path 'vector-db\\qdrant\\qdrant.exe')) { throw 'qdrant.exe is not on this agent (it is git-ignored). Copy it into vector-db\\qdrant\\.' }
                    $env:QDRANT_STORAGE_DIR = Join-Path $env:WORKSPACE 'qdrant-data'
                    $p = Start-Process powershell -PassThru -WindowStyle Hidden `
                         -ArgumentList '-ExecutionPolicy','Bypass','-File','vector-db\\start-qdrant.ps1' `
                         -RedirectStandardOutput reports\\qdrant.log -RedirectStandardError reports\\qdrant.err.log
                    $p.Id | Set-Content qdrant.pid
                    for ($i = 0; $i -lt 30; $i++) {
                        try { Invoke-RestMethod "$env:QDRANT_URL/readyz" -TimeoutSec 2 | Out-Null; Write-Host 'Qdrant is ready'; exit 0 } catch { Start-Sleep 2 }
                    }
                    throw 'Qdrant did not become ready in 60s'
                '''
            }
        }

        stage('Integration tests') {
            steps {
                withCredentials([
                    usernamePassword(credentialsId: 'banking-mysql', usernameVariable: 'MYSQL_USER', passwordVariable: 'MYSQL_PASSWORD'),
                    string(credentialsId: 'banking-mcp-token', variable: 'MCP_HTTP_AUTH_TOKEN'),
                    string(credentialsId: 'banking-anthropic-key', variable: 'ANTHROPIC_API_KEY')
                ]) {
                    // 1. Node suites: they host their own in-process app, so run them before the API starts.
                    dir('server') {
                        bat 'node --test --test-concurrency=1 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination="%REPORTS%\\node-mcp.xml" "test/mcp/*.test.js"'
                        bat 'node --test --test-concurrency=1 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination="%REPORTS%\\node-rag.xml" "test/rag/*.test.js"'
                    }

                    // 2. Start the Express API in the background and wait for /api/health (MySQL connectivity).
                    powershell '''
                        $p = Start-Process node -ArgumentList 'src/server.js' -WorkingDirectory server -PassThru -WindowStyle Hidden `
                             -RedirectStandardOutput reports\\server.log -RedirectStandardError reports\\server.err.log
                        $p.Id | Set-Content server.pid
                        for ($i = 0; $i -lt 60; $i++) {
                            try { Invoke-RestMethod "$env:BANKING_API_URL/api/health" -TimeoutSec 2 | Out-Null; Write-Host 'API is healthy'; exit 0 } catch { Start-Sleep 2 }
                        }
                        Get-Content reports\\server.err.log -ErrorAction SilentlyContinue
                        throw 'API did not become healthy in 120s'
                    '''

                    // 3. Python API, MCP and RAG suites against the running API.
                    dir('qa-tests') {
                        script {
                            def marks = []
                            if (!params.RUN_LIVE_LLM) { marks << 'not live_llm' }
                            if (!params.RUN_SLOW)     { marks << 'not slow' }
                            def markArg = marks ? "-m \"${marks.join(' and ')}\"" : ''
                            bat ".venv\\Scripts\\python -m pytest tests -v ${markArg} --junitxml=\"%REPORTS%\\pytest.xml\""
                        }
                    }
                }
            }
        }
    }

    post {
        always {
            // Stop background processes started by this build (the whole process tree).
            powershell '''
                foreach ($f in 'server.pid', 'qdrant.pid') {
                    if (Test-Path $f) {
                        $procId = Get-Content $f
                        & taskkill /PID $procId /T /F 2>$null | Out-Null
                        Remove-Item $f -Force
                    }
                }
                exit 0
            '''
            junit allowEmptyResults: true, testResults: 'reports/*.xml'
            archiveArtifacts allowEmptyArchive: true, artifacts: 'reports/**, frontend/dist/**'
        }
        cleanup {
            dir('qdrant-data') { deleteDir() }
        }
    }
}
