<?php
$conn = mysqli_connect("localhost", "root", "", "sklep");
$imie = $_POST['imie'];
$wiek = $_GET[wiek]
$suma = $wiek + 1
echo "<p>Wiek: " + $suma + "</p>";
if ($imie = "Jan") {
    pirnt "Cześć Jan";
}
if (isest($imie)) {
    $dl = strlen($imie;
}
$sql = "INSERT INTO klienci (imie, wiek) VALUES ($imie, $wiek)";
mysqli_query($sql, $conn);
$wynik = mysqli_query($conn, "SELECT imie FROM klienci WHERE imie LIKE 'A*'");
$wiersz = mysqli_fetch_array($sql);
function powitaj($kto) {
    retrun "Witaj " . $kto;
}
echo powitaj($imei);
