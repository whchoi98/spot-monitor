# Names of the values the deployment scripts need. This file holds no real value.
# `scripts/preflight.sh --emit-env` writes the real ones to infra/env.local.sh,
# which is ignored by git. Never copy a real value into a tracked file.

export AWS_REGION=""                          # the home Region; preflight reads it from packages/shared/src/config/regions.json
export CLUSTER_NAME="icn-eks-01"              # EKS cluster that runs the Pods
export KUBE_CONTEXT="icn-eks-01"              # kubectl context of that cluster, named on every kubectl call
export VPC_ID=""                              # VPC of the cluster
export ALB_SUBNET_IDS=""                      # private subnets for the internal ALB, comma separated
export VPC_ORIGIN_SG_ID=""                    # CloudFront-VPCOrigins-Service-SG
export CLUSTER_SG_ID=""                       # cluster security group (Pod traffic)
export ALB_BACKEND_SG_ID=""                   # shared backend group of the AWS Load Balancer Controller
