# Deployment Overview

The goal of this page is to provide an overview of the ways to run VIAME or VIAME Web in various types of compute environments.

## Contents

* [Using our deployment of VIAME Web](#using-our-public-server)
* [Running your own instance of VIAME Web](#running-your-own-instance)
* [Using the VIAME command line and project folders in a cloud environment](#viame-cli-with-project-folders)
* [Hybrid options for integrating data from cloud storage such as GCP Buckets or S3 into an existing deployment](#hybrid-options-for-storage)

## Our server vs running your own

| Using our server | Running your own |
|----------|-----------|
Free to use; no maintenance costs | You pay hosting and maintenance costs |
Always up to date | Possible to configure automated updates |
One shared environment for everyone | Your organization has full control over access |
Our team monitors this service for errors and can respond to issues proactively | Support requires logs, screenshots, and other error information if applicable
Our team can provide guidance on annotation and training because we have direct access to your data | Support usually requires example data and annotations
Having user data in our environment helps us understand user needs and improve the product | Feedback is always appreciated.
Limited shared compute resources (2 GPUs) available to process jobs. | As much compute as you pay for

## NOAA Google Cloud Computing resources
For deploying an instance in NOAA Fisheries GCP environment please use the following repository for reference:

[VIAME-Web NOAA GCP](https://github.com/us-amlr/viame-web-noaa-gcp)

## Using our public server

The easiest option to get started using VIAME is to [try our public server](Web-Version.md).

## Running your own instance

You may wish to run your own deployment of VIAME Web in your lab or a cloud environment.  Deploying VIAME Web is relatively straightforward with `docker-compose`. If you are upgrading an existing Girder 3 deployment, start with [Upgrading to Girder 5](Deployment-Girder-5-Upgrade.md).

By default, Docker Compose starts DIVE with GPU pipeline/training workers enabled. Use `--profile cpu` when launching Compose to run CPU-only workers.

| Environment | Instructions |
|-------------|--------------|
**Local server** | If you already have SSH access to an existing server and `sudo` permissions, [proceed to the docker compose guide](Deployment-Docker-Compose.md).
**Google&nbsp;Cloud** | Continue to the [Provisioning Google Cloud](Deployment-Provision.md) page for `Scenario 1` |
**AWS / Azure** | Create a server on your own through the cloud management console, then [proceed to the docker compose guide](Deployment-Docker-Compose.md).

## VIAME CLI with project folders

You may not want to use the web annotator and job orchestration at all, and instead run VIAME using the command line in a cloud environment with GPU.

| Environment | Instructions |
|-------------|--------------|
**Local server** | This is a standard VIAME install.  See the [VIAME documentation install instructions](https://github.com/VIAME/VIAME).
**Google&nbsp;Cloud** | Continue to the [Provisioning Google Cloud](Deployment-Provision.md) page for `Scenario 2` |
**AWS / Azure** | Create a server through the cloud management console, then [proceed to the VIAME documentation install instructions](https://github.com/VIAME/VIAME).

## Hybrid options for storage

Any instance of VIAME Web, including our public server, can connect to S3-compatible storage.  This means your lab or group could make your existing data available at [viame.kitware.com](https://viame.kitware.com), either privately or publicly.

| Storage Product | Support level |
|-----------------|---------------|
Google Cloud Buckets | Use as backing storage, import existing data, monitor for changes and automatically discover new uploads
AWS S3 | Use as backing storage, import existing data
MinIO | Use as backing storage, import existing data
Azure Blob Storage | Limited import support using [MinIO Azure Gateway](https://docs.min.io/docs/minio-gateway-for-azure.html)

See [Cloud Storage Integration](Deployment-Storage.md) for credentials and mirroring setup, and [AssetStore Importing and Data Structure](Deployment-AssetStore-Import.md) for how to organize videos, image sequences, annotations, and metadata in the bucket.



## Get Help

[Contact us](Support.md) for support with any of these topics.
