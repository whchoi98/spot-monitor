#!/usr/bin/env bash
# Records AWS responses that the collector tests read. Read-only calls only.
#
#   scripts/record-fixtures.sh <region> [<region> ...]
#
# Writes fixtures/ec2/*.json, fixtures/pricing/get-products.json and fixtures/advisor/spot-advisor.json.
set -euo pipefail

[ $# -ge 1 ] || { echo "usage: $0 <region> [<region> ...]" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/fixtures"
mkdir -p "$out/ec2" "$out/pricing" "$out/advisor"

types="m7g.medium m7g.large m7g.xlarge m7g.2xlarge c6g.large t4g.nano g6e.4xlarge g5.12xlarge p5.48xlarge g7e.2xlarge"
csv=${types// /,}
since=$(date -u -d '2 days ago' +%Y-%m-%dT%H:%M:%SZ)
pricing_region=$(jq -r .pricingEndpointRegion "$root/packages/shared/src/config/regions.json")

for region in "$@"; do
  echo "recording $region" >&2
  aws ec2 describe-instance-types --region "$region" --filters "Name=instance-type,Values=$csv" --output json \
    > "$out/ec2/instance-types.$region.json"
  aws ec2 describe-instance-type-offerings --region "$region" --location-type availability-zone-id \
    --filters "Name=instance-type,Values=$csv" --output json > "$out/ec2/offerings.$region.json"
  aws ec2 describe-availability-zones --region "$region" --output json > "$out/ec2/zones.$region.json"
  # shellcheck disable=SC2086
  aws ec2 describe-spot-price-history --region "$region" --instance-types $types \
    --product-descriptions Linux/UNIX --start-time "$since" --output json > "$out/ec2/spot-price-history.$region.json"
done

# On-Demand prices of two types in the first region. TERM_MATCH filters are ANDed, so one call per type.
first=$1
price_list='[]'
for type in c6g.large m7g.large; do
  page=$(aws pricing get-products --region "$pricing_region" --service-code AmazonEC2 --output json --filters \
    "Type=TERM_MATCH,Field=regionCode,Value=$first" \
    "Type=TERM_MATCH,Field=instanceType,Value=$type" \
    "Type=TERM_MATCH,Field=operatingSystem,Value=Linux" \
    "Type=TERM_MATCH,Field=tenancy,Value=Shared" \
    "Type=TERM_MATCH,Field=preInstalledSw,Value=NA" \
    "Type=TERM_MATCH,Field=capacitystatus,Value=Used" \
    "Type=TERM_MATCH,Field=marketoption,Value=OnDemand")
  price_list=$(jq -c --argjson page "$page" '. + $page.PriceList' <<< "$price_list")
done
jq -n --argjson list "$price_list" '{PriceList: $list}' > "$out/pricing/get-products.json"

# Spot Advisor: keep only the recorded regions and types.
regions_json=$(printf '%s\n' "$@" | jq -R . | jq -sc .)
types_json=$(printf '%s\n' $types | jq -R . | jq -sc .)
curl -fsS https://spot-bid-advisor.s3.amazonaws.com/spot-advisor-data.json \
  | jq --argjson regions "$regions_json" --argjson types "$types_json" '{
      ranges,
      spot_advisor: (.spot_advisor | with_entries(select(.key as $r | $regions | index($r)))
        | map_values({Linux: (.Linux | with_entries(select(.key as $t | $types | index($t))))}))
    }' > "$out/advisor/spot-advisor.json"

ls -la "$out/ec2" "$out/pricing" "$out/advisor" >&2
