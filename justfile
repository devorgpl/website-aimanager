manager_location := `grep -E '^MANAGER_LOCATION=' .env | cut -d= -f2-`

# Sync the project to MANAGER_LOCATION from .env (e.g. user@host:/path) over ssh
deploy-manager:
    test -n "{{manager_location}}" || { echo "MANAGER_LOCATION is not set in .env" >&2; exit 1; }
    rsync -avz \
        --exclude '.git/' \
        --exclude '/data/' \
        --exclude '/tmp/' \
        --exclude '.env' \
        --exclude 'node_modules/' \
        --exclude 'dist/' \
        ./ "{{manager_location}}/"
