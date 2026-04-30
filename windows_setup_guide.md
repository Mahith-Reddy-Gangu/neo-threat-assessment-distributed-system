# Local Environment Setup Guide: NASA NEO Threat Assessment

This guide outlines the exact steps to configure your Lenovo Slim 5 (i5 12th Gen) Windows environment to run the entire project natively, bypassing the need for Docker.

## 1. Prerequisites Download List
Before starting, download the following installers for Windows:
*   **Node.js:** [Download the LTS version](https://nodejs.org/)
*   **MongoDB Community Server:** [Download Here](https://www.mongodb.com/try/download/community) (Choose Windows, MSI package)
*   **MongoDB Shell (mongosh):** [Download Here](https://www.mongodb.com/try/download/shell) (Choose Windows MSI)
*   **MySQL Installer:** [Download Here](https://dev.mysql.com/downloads/installer/) (Download the larger offline installer)
*   **C++ Compiler (Optional if using Java):** [Download MSYS2](https://www.msys2.org/) (for GCC/G++)
*   **Java JDK (Optional if using C++):** [Download Oracle JDK 21](https://www.oracle.com/java/technologies/downloads/#jdk21-windows)

---

## 2. MongoDB Setup (The Data Lake)
Because the project requires **MongoDB Change Streams**, MongoDB *must* be run as a Replica Set.

1.  Run the MongoDB Community Server installer. Choose **"Complete"** setup. Leave "Install MongoDB as a Service" checked, but we will override it to run as a Replica Set.
2.  Run the MongoDB Shell (`mongosh`) installer.
3.  Open the Start Menu, search for **Command Prompt**, right-click it and select **Run as Administrator**.
4.  Stop the default MongoDB service (since we need to run it specially) and create a data directory:
    ```cmd
    net stop MongoDB
    mkdir C:\data\db
    ```
5.  Start MongoDB with Replica Set enabled (matching `rs0` from your docker file). **Keep this terminal window open!**
    ```cmd
    "C:\Program Files\MongoDB\Server\7.0\bin\mongod.exe" --port 27017 --dbpath "C:\data\db" --replSet rs0
    ```
    *(Note: If your MongoDB version is different, replace `7.0` with your version number like `8.0` in the path).*
6.  Open a **new** Command Prompt window and initialize the replica set by running:
    ```cmd
    mongosh
    ```
    Once inside the shell (you'll see a `test>` prompt), type:
    ```javascript
    rs.initiate()
    ```
    You should see `{ ok: 1 }`. Your MongoDB is now ready!

---

## 3. MySQL Setup (The Relational Ledger)
Your design specifies a normalized relational database. The Docker file used MySQL 8.0.

1.  Run the **MySQL Installer**.
2.  Choose the **"Server only"** setup type and click Next -> Execute.
3.  During configuration:
    *   **Config Type:** Development Computer
    *   **Port:** Leave as `3306`
    *   **Authentication Method:** Use Strong Password Encryption.
    *   **Root Account Password:** Set it exactly to `root`. (Confirm it as `root`).
    *   **Windows Service:** Leave defaults (it will start MySQL automatically in the background).
4.  Once finished, open the Start Menu and search for **MySQL Command Line Client**. Open it and enter the password (`root`).
5.  Create your project database by typing exactly:
    ```sql
    CREATE DATABASE neo_threat_db;
    exit
    ```

---

## 4. Node.js Setup (Ingestion & Broadcasting)
This handles pulling data from NASA and streaming it to your frontend.

1.  Run the Node.js installer and click through the defaults. (Check the box that says "Automatically install the necessary tools" if prompted, as it helps with native modules).
2.  Verify the installation. Open Command Prompt and type:
    ```cmd
    node -v
    npm -v
    ```
    You should see version numbers print out.

---

## 5. Analytics Engine Setup (C++ or Java)
Your specs say the heavy math (Torino Scale) will run on a background microservice in C++ or Java. Choose one:

### Option A: Using Java (Recommended for easier MongoDB/MySQL drivers)
1.  Run the JDK 21 installer.
2.  Set up Environment Variables:
    *   Hit the Windows Key, type **"Environment Variables"** and hit Enter.
    *   Under "System variables", click "New".
    *   Variable name: `JAVA_HOME`
    *   Variable value: `C:\Program Files\Java\jdk-21` (Verify this path exists)
3.  Verify by opening Command Prompt and typing: `java -version`

### Option B: Using C++ (Maximum Performance flex)
1.  Run the MSYS2 installer.
2.  Once installed, a terminal will open. Run this command to install the GCC compiler:
    ```bash
    pacman -S mingw-w64-ucrt-x86_64-gcc
    ```
    Press `Y` when prompted.
3.  Add the compiler to your Windows PATH:
    *   Hit the Windows Key, type **"Environment Variables"** and hit Enter.
    *   Find the `Path` variable under "System variables", select it, and click "Edit".
    *   Click "New" and add: `C:\msys64\ucrt64\bin`
4.  Verify by opening a new Command Prompt and typing: `g++ --version`

---

## 6. Starting Your Development Workflow
Whenever you sit down to work on this project, here is your startup routine:

1.  **MySQL** is already running as a background Windows service.
2.  Open Terminal 1 and start **MongoDB**:
    `"C:\Program Files\MongoDB\Server\7.0\bin\mongod.exe" --port 27017 --dbpath "C:\data\db" --replSet rs0`
3.  Open Terminal 2 and start your **Node.js Ingestion daemon** (once you've written it): `node index.js`
4.  Open Terminal 3 and compile/run your **C++/Java Engine**.
5.  Open Terminal 4 and start your **Node.js Socket server**.
6.  Open your **HTML file** in a web browser.
