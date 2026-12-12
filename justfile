manager_location := `grep -E '^MANAGER_LOCATION=' .env | cut -d= -f2-`
# MANAGER_LOCATION is user@host:/path; split it for ssh
manager_host := `grep -E '^MANAGER_LOCATION=' .env | cut -d= -f2- | cut -d: -f1`
manager_path := `grep -E '^MANAGER_LOCATION=' .env | cut -d= -f2- | cut -d: -f2-`

# Sync the project to MANAGER_LOCATION from .env (e.g. user@host:/path) over ssh, then rebuild and restart it
deploy-manager: _check-location && docker-up
    rsync -avz \
        --exclude '.git/' \
        --exclude '/data/' \
        --exclude '/tmp/' \
        --exclude '.env' \
        --exclude 'node_modules/' \
        --exclude 'dist/' \
        ./ "{{manager_location}}/"

# Build and (re)start the container on the manager host
docker-up: _check-location
    ssh {{manager_host}} 'cd "{{manager_path}}" && docker compose up -d --build'

# Stop the container on the manager host
docker-down: _check-location
    ssh {{manager_host}} 'cd "{{manager_path}}" && docker compose down'

_check-location:
    @test -n "{{manager_location}}" || { echo "MANAGER_LOCATION is not set in .env" >&2; exit 1; }
