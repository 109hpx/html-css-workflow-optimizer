<?php
$conn = mysqli_connect("localhost", "root", "", "sklep");
$imie = $_POST['imie'];
$wiek = $_GET['wiek'];
$suma = $wiek + 1;
echo "<p>Wiek: " . $suma . "</p>";
if ($imie == "Jan") {
    print "Cześć Jan";
}
if (isset($imie)) {
    $dl = strlen($imie);
}
$sql = "INSERT INTO klienci (imie, wiek) VALUES ('$imie', $wiek)";
mysqli_query($conn, $sql);
$wynik = mysqli_query($conn, "SELECT imie FROM klienci WHERE imie LIKE 'A%'");
$wiersz = mysqli_fetch_array($sql);
function powitaj($kto) {
    return "Witaj " . $kto;
}
echo powitaj($imie);
mysqli_close($conn);
