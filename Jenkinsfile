pipeline {
    agent any

    options {
        timestamps()
        disableConcurrentBuilds()
        buildDiscarder(logRotator(numToKeepStr: '5'))
        timeout(time: 20, unit: 'MINUTES')
    }

    environment {
        DOCKERHUB_USER = 'aditidangale'
        IMAGE_TAG      = "1.2.0-${env.BUILD_NUMBER}"
        DEPLOY_ENV     = '/opt/shopflow-deploy/.env'
        LIVE_URL       = 'https://shopflow-aditi.duckdns.org'
    }

    stages {
        stage('1. Checkout') {
            steps {
                checkout scm
                sh 'git log -1 --oneline'
            }
        }

        stage('2. Secret Hygiene & Compose Validation') {
            steps {
                sh '''
                    set -e
                    if git ls-files | grep -Eq '(^|/)\\.env$|\\.pem$|\\.bak$'; then
                        echo "FAIL: Secret file detected in Git tracking!"
                        exit 1
                    fi
                    echo "PASS: Zero secret files tracked in Git."
                    docker compose --env-file "$DEPLOY_ENV" config --quiet
                    echo "PASS: docker-compose.yml syntax is valid."
                '''
            }
        }

        stage('3. SonarScanner & Quality Gate') {
            steps {
                withCredentials([string(credentialsId: 'sonarcloud-token', variable: 'SONAR_TOKEN')]) {
                    sh '''
                        set -e
                        chmod -R a+rX "$WORKSPACE"
                        docker run --rm \
                            --memory=1024m \
                            --memory-swap=1536m \
                            -e SONAR_HOST_URL="https://sonarcloud.io" \
                            -e SONAR_TOKEN="$SONAR_TOKEN" \
                            -e SONAR_SCANNER_JAVA_OPTS="-Xms128m -Xmx512m" \
                            -v "$WORKSPACE:/usr/src" \
                            sonarsource/sonar-scanner-cli:latest \
                            -Dsonar.javascript.node.maxspace=512 \
                            -Dsonar.qualitygate.wait=true \
                            -Dsonar.qualitygate.timeout=300
                    '''
                }
            }
        }

        stage('4. Build Immutable Docker Images') {
            steps {
                sh '''
                    set -e
                    docker compose --env-file "$DEPLOY_ENV" build --pull frontend product-service order-service
                    docker images | grep "${DOCKERHUB_USER}/shopflow-"
                '''
            }
        }

        stage('5. Trivy Container Vulnerability Scan') {
            steps {
                sh '''
                    set -e
                    for svc in frontend product-service order-service; do
                        IMG="${DOCKERHUB_USER}/shopflow-${svc}:${IMAGE_TAG}"
                        echo "=== Scanning ${IMG} ==="
                        trivy image --severity HIGH,CRITICAL --no-progress "${IMG}"
                        trivy image --severity CRITICAL --ignore-unfixed --exit-code 1 --no-progress "${IMG}"
                    done
                '''
            }
        }

        stage('6. Push Verified Images to Docker Hub') {
            steps {
                withCredentials([usernamePassword(
                    credentialsId: 'dockerhub-creds',
                    usernameVariable: 'DOCKER_USER',
                    passwordVariable: 'DOCKER_PASS'
                )]) {
                    sh '''
                        set -e
                        echo "$DOCKER_PASS" | docker login -u "$DOCKER_USER" --password-stdin
                        for svc in frontend product-service order-service; do
                            docker push "${DOCKERHUB_USER}/shopflow-${svc}:${IMAGE_TAG}"
                            docker tag  "${DOCKERHUB_USER}/shopflow-${svc}:${IMAGE_TAG}" "${DOCKERHUB_USER}/shopflow-${svc}:latest"
                            docker push "${DOCKERHUB_USER}/shopflow-${svc}:latest"
                        done
                    '''
                }
            }
        }

        stage('7. Deploy & Live Smoke Test') {
            steps {
                sh '''
                    set -e
                    docker compose --env-file "$DEPLOY_ENV" up -d --no-deps --no-build \
                        product-service order-service frontend

                    echo "Waiting for container healthchecks..."
                    sleep 15
                    docker compose --env-file "$DEPLOY_ENV" ps

                    curl -sf "${LIVE_URL}/health/products" | grep -q '"status":"ok"'
                    curl -sf "${LIVE_URL}/health/orders"   | grep -q '"status":"ok"'

                    ORDERS_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${LIVE_URL}/api/orders")
                    DECR_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${LIVE_URL}/api/products/1/decrement")
                    echo "Unauthenticated /api/orders HTTP: ${ORDERS_CODE} | Public /decrement HTTP: ${DECR_CODE}"

                    test "$ORDERS_CODE" = "401"
                    test "$DECR_CODE"   = "403"
                    echo "PASS: ShopFlow ${IMAGE_TAG} deployed and verified live!"
                '''
            }
        }
    }

    post {
        always {
            sh 'docker logout || true'
            sh 'docker image prune -f || true'
        }
        success {
            echo "Pipeline SUCCEEDED: ShopFlow ${IMAGE_TAG} passed Sonar Quality Gate, Trivy scan, and live smoke tests."
        }
        failure {
            echo "Pipeline FAILED: Check Stage logs above (Sonar Quality Gate, Trivy CVE, or Smoke Test)."
        }
    }
}
