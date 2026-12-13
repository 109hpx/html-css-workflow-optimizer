<?php
$imie = $_POST['imie'];
$wiek = $_POST['wiek'];
if ($wiek == 18) {
    echo "Witaj " . $imie;
}
$conn = mysqli_connect('localhost', 'root', '', 'szkola');
$sql = "SELECT * FROM uczniowie WHERE imie = '$imie'";
$wynik = mysqli_query($conn, $sql);
while ($row = mysqli_fetch_assoc($wynik)) {
    echo "Imię: $row[imie]";
}
mysqli_close($conn);
