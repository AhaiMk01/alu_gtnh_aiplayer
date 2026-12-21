plugins {
    id("com.gtnewhorizons.gtnhconvention")
}

// No test framework is available offline here, so the checks under src/test are plain programs.
val runChecks = listOf("task.StatusLabelCheck", "util.TallyCheck").map { check ->
    tasks.register<JavaExec>("run" + check.substringAfter('.')) {
        classpath = sourceSets["test"].runtimeClasspath
        mainClass.set("alu.aiplayer.$check")
    }
}

tasks.named<Test>("test") {
    failOnNoDiscoveredTests = false
    dependsOn(runChecks)
}
