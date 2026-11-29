
pipeline {
    agent any

    stages {
        stage('Checkout') {
            steps {
                echo 'Checking out Banking AI Test Lab'
                checkout scm
            }
        }

        stage('Create Python Environment') {
            steps {
                dir('backend') {
                    bat 'py -3.14 -m venv .venv'
                    bat '.venv\\Scripts\\python.exe -m pip install --upgrade pip'
                    bat '.venv\\Scripts\\python.exe -m pip install -r requirements.txt'
                }
            }
        }


stage('Run GenAI Tests') {
    steps {
        withCredentials([
            string(
                credentialsId: 'anthropic-api-key',
                variable: 'ANTHROPIC_API_KEY'
            )
        ]) {
            dir('backend') {
                bat '.venv\\Scripts\\python.exe -m pytest tests/ -v'
            }
        }
    }
}

    }

    post {
        success {
            echo 'Banking AI tests passed!'
        }
        failure {
            echo 'Banking AI tests failed!'
        }
    }
}
